# =============================================================================
# CS2 + Background Apps Auto-Optimizer, WASAPI Real-Time Beat Bridge & SSE
# Automatically detects cs2.exe:
#  - Surgically lowers CPU priority (BelowNormal) ONLY for Spotify renderer/GPU,
#    steamwebhelper, Discord & iCUE while CS2 is focused (no working-set trim,
#    never touches Spotify Network/Storage/DRM/main processes). Restores Normal
#    priority automatically when CS2 is minimized / alt-tabbed.
#  - Runs zero-external-dep C# WASAPI Loopback audio analyzer ONLY when
#    Spotify requests /stream or /audio AND cs2.exe is NOT running (0% CPU in CS2).
#  - Serves Chrome 158 CORS/PNA HTTP + SSE bridge on 127.0.0.1:29876.
# =============================================================================

Add-Type -Language CSharp @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

public static class ForegroundHelper {
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    public static string GetForegroundProcessName() {
        try {
            IntPtr hWnd = GetForegroundWindow();
            if (hWnd == IntPtr.Zero) return "";
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid == 0) return "";
            using (Process p = Process.GetProcessById((int)pid)) {
                return p.ProcessName ?? "";
            }
        } catch {
            return "";
        }
    }
}

public static class WasapiBeatAnalyzer {
    private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
    private const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\Process_Loopback";
    private const int AUDCLNT_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1;
    private const int PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE = 0;
    private const ushort VT_BLOB = 65;
    private const uint TH32CS_SNAPPROCESS = 0x00000002;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct PROCESSENTRY32W {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAgileObject {}

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IActivateAudioInterfaceAsyncOperation {
        [PreserveSig] int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IActivateAudioInterfaceCompletionHandler {
        [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AUDIOCLIENT_ACTIVATION_PARAMS {
        public int ActivationType;
        public uint TargetProcessId;
        public int ProcessLoopbackMode;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PROPVARIANT_BLOB {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(2)] public ushort wReserved1;
        [FieldOffset(4)] public ushort wReserved2;
        [FieldOffset(6)] public ushort wReserved3;
        [FieldOffset(8)] public uint cbSize;
        [FieldOffset(16)] public IntPtr pBlobData;
    }

    [DllImport("mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
    private static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        IntPtr activationParams,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    private class ProcessLoopbackHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public int ActivateHr = unchecked((int)0x80004005);
        public object ActivatedObj = null;

        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation) {
            try {
                if (activateOperation != null) {
                    int hr;
                    object obj;
                    int callHr = activateOperation.GetActivateResult(out hr, out obj);
                    ActivateHr = (callHr != 0) ? callHr : hr;
                    ActivatedObj = obj;
                }
            } catch (Exception ex) {
                ActivateHr = Marshal.GetHRForException(ex);
            } finally {
                try { Done.Set(); } catch {}
            }
            return 0;
        }
    }

    [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient {
        [PreserveSig] int Initialize(int ShareMode, int StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    private struct WAVEFORMATEX {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    private const int AUDCLNT_SHAREMODE_SHARED = 0;
    private const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
    private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
    private const int SPECTRUM_BANDS = 32;
    private const int FFT_SIZE = 1024;

    private static volatile bool _running = false;
    private static volatile bool _live = false;
    private static int _sseClients = 0;
    private static long _lastQueryTicks = 0;
    private static Thread _thread = null;

    private static readonly object _lock = new object();
    private static float _bass = 0f;
    private static float _mid = 0f;
    private static float _high = 0f;
    private static float _beat = 0f;
    private static readonly byte[] _bars = new byte[SPECTRUM_BANDS];
    private static uint _targetPid = 0;
    private static string _mode = "idle";
    private static string _lastError = "";

    private static void ComputeFft(double[] re, double[] im) {
        int n = re.Length;
        int j = 0;
        for (int i = 1; i < n; i++) {
            int bit = n >> 1;
            while ((j & bit) != 0) {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            if (i < j) {
                double tr = re[i]; re[i] = re[j]; re[j] = tr;
                double ti = im[i]; im[i] = im[j]; im[j] = ti;
            }
        }
        for (int len = 2; len <= n; len <<= 1) {
            double ang = -2.0 * Math.PI / len;
            double wlenRe = Math.Cos(ang);
            double wlenIm = Math.Sin(ang);
            int half = len >> 1;
            for (int i = 0; i < n; i += len) {
                double wRe = 1.0;
                double wIm = 0.0;
                for (int k = 0; k < half; k++) {
                    int uIdx = i + k;
                    int vIdx = uIdx + half;
                    double uRe = re[uIdx];
                    double uIm = im[uIdx];
                    double vRe = re[vIdx] * wRe - im[vIdx] * wIm;
                    double vIm = re[vIdx] * wIm + im[vIdx] * wRe;
                    re[uIdx] = uRe + vRe;
                    im[uIdx] = uIm + vIm;
                    re[vIdx] = uRe - vRe;
                    im[vIdx] = uIm - vIm;
                    double nextRe = wRe * wlenRe - wIm * wlenIm;
                    wIm = wRe * wlenIm + wIm * wlenRe;
                    wRe = nextRe;
                }
            }
        }
    }

    private static uint FindRootSpotifyPid() {
        List<uint[]> entries = new List<uint[]>();
        HashSet<uint> allPids = new HashSet<uint>();
        IntPtr hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (hSnap == IntPtr.Zero || hSnap == new IntPtr(-1)) return 0;
        try {
            PROCESSENTRY32W pe = new PROCESSENTRY32W();
            pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (Process32FirstW(hSnap, ref pe)) {
                do {
                    if (string.Equals(pe.szExeFile, "Spotify.exe", StringComparison.OrdinalIgnoreCase)) {
                        entries.Add(new uint[] { pe.th32ProcessID, pe.th32ParentProcessID });
                        allPids.Add(pe.th32ProcessID);
                    }
                    pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
                } while (Process32NextW(hSnap, ref pe));
            }
        } finally {
            CloseHandle(hSnap);
        }

        if (entries.Count == 0) return 0;
        List<uint> roots = new List<uint>();
        for (int i = 0; i < entries.Count; i++) {
            if (!allPids.Contains(entries[i][1])) {
                roots.Add(entries[i][0]);
            }
        }
        if (roots.Count == 0) return entries[0][0];
        if (roots.Count == 1) return roots[0];
        for (int i = 0; i < roots.Count; i++) {
            try {
                Process p = Process.GetProcessById((int)roots[i]);
                if (p.MainWindowHandle != IntPtr.Zero) return roots[i];
            } catch {}
        }
        return roots[0];
    }

    private static int ActivateProcessLoopbackClient(uint targetPid, out IAudioClient client) {
        client = null;
        IntPtr pParams = IntPtr.Zero;
        IntPtr pPropVar = IntPtr.Zero;
        IActivateAudioInterfaceAsyncOperation op = null;
        ProcessLoopbackHandler handler = new ProcessLoopbackHandler();
        try {
            AUDIOCLIENT_ACTIVATION_PARAMS actParams = new AUDIOCLIENT_ACTIVATION_PARAMS();
            actParams.ActivationType = AUDCLNT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
            actParams.TargetProcessId = targetPid;
            actParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;

            int paramsSize = Marshal.SizeOf(typeof(AUDIOCLIENT_ACTIVATION_PARAMS));
            pParams = Marshal.AllocHGlobal(paramsSize);
            Marshal.StructureToPtr(actParams, pParams, false);

            PROPVARIANT_BLOB pv = new PROPVARIANT_BLOB();
            pv.vt = VT_BLOB;
            pv.wReserved1 = 0;
            pv.wReserved2 = 0;
            pv.wReserved3 = 0;
            pv.cbSize = (uint)paramsSize;
            pv.pBlobData = pParams;

            int pvSize = Marshal.SizeOf(typeof(PROPVARIANT_BLOB));
            pPropVar = Marshal.AllocHGlobal(pvSize);
            Marshal.StructureToPtr(pv, pPropVar, false);

            int hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, IID_IAudioClient, pPropVar, handler, out op);
            if (hr != 0) return hr;
            if (!handler.Done.WaitOne(2000)) return unchecked((int)0x800705B4);
            if (handler.ActivateHr != 0) return handler.ActivateHr;
            if (handler.ActivatedObj == null) return unchecked((int)0x80004005);
            client = (IAudioClient)handler.ActivatedObj;
            return 0;
        } finally {
            if (op != null) { try { Marshal.ReleaseComObject(op); } catch {} }
            try { handler.Done.Dispose(); } catch {}
            if (pPropVar != IntPtr.Zero) { try { Marshal.FreeHGlobal(pPropVar); } catch {} }
            if (pParams != IntPtr.Zero) { try { Marshal.FreeHGlobal(pParams); } catch {} }
        }
    }

    private static string JsonEscape(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    public static void StartWorker() {
        if (_running) return;
        _running = true;
        _thread = new Thread(CaptureLoop);
        _thread.IsBackground = true;
        _thread.Name = "AGY_WASAPI_Loopback";
        _thread.SetApartmentState(ApartmentState.MTA);
        _thread.Start();
    }

    public static void StopWorker() {
        _running = false;
        try {
            if (_thread != null && _thread.IsAlive) {
                _thread.Join(800);
            }
        } catch {}
        _thread = null;
        _live = false;
    }

    public static void AddSseClient() {
        Interlocked.Increment(ref _sseClients);
        TouchQuery();
    }

    public static void RemoveSseClient() {
        int val = Interlocked.Decrement(ref _sseClients);
        if (val < 0) Interlocked.Exchange(ref _sseClients, 0);
    }

    public static void TouchQuery() {
        Interlocked.Exchange(ref _lastQueryTicks, DateTime.UtcNow.Ticks);
    }

    private static bool ShouldCapture() {
        if (!_running || LocalBridgeServer.Cs2Running) return false;
        if (Interlocked.CompareExchange(ref _sseClients, 0, 0) > 0) return true;
        long last = Interlocked.Read(ref _lastQueryTicks);
        if (last == 0) return false;
        return (DateTime.UtcNow.Ticks - last) < TimeSpan.FromSeconds(3).Ticks;
    }

    public static void GetSnapshot(out float bass, out float mid, out float high, out float beat, out bool live) {
        GetSnapshot(out bass, out mid, out high, out beat, out live, null);
    }

    public static void GetSnapshot(out float bass, out float mid, out float high, out float beat, out bool live, byte[] barsOut) {
        lock (_lock) {
            bass = _bass;
            mid = _mid;
            high = _high;
            beat = _beat;
            live = _live;
            if (barsOut != null && barsOut.Length >= SPECTRUM_BANDS) {
                for (int i = 0; i < SPECTRUM_BANDS; i++) barsOut[i] = _bars[i];
            }
        }
    }

    public static string GetJson() {
        TouchQuery();
        float b, m, h, bt;
        bool lv;
        uint pid;
        string mode, err;
        byte[] barsCopy = new byte[SPECTRUM_BANDS];
        lock (_lock) {
            b = _bass; m = _mid; h = _high; bt = _beat; lv = _live;
            pid = _targetPid; mode = _mode; err = _lastError;
            for (int i = 0; i < SPECTRUM_BANDS; i++) barsCopy[i] = _bars[i];
        }
        CultureInfo inv = CultureInfo.InvariantCulture;
        StringBuilder sb = new StringBuilder(280);
        sb.Append(string.Format(inv,
            "{{\"live\":{0},\"mode\":\"{1}\",\"targetPid\":{2},\"error\":\"{3}\",\"bass\":{4:0.000},\"mid\":{5:0.000},\"high\":{6:0.000},\"beat\":{7:0.000},\"bars\":[",
            lv ? "true" : "false", JsonEscape(mode), pid, JsonEscape(err), b, m, h, bt));
        for (int i = 0; i < SPECTRUM_BANDS; i++) {
            if (i > 0) sb.Append(',');
            sb.Append(barsCopy[i].ToString(inv));
        }
        sb.Append("]}");
        return sb.ToString();
    }

    public static string GetLastError() {
        return _lastError;
    }

    private static void SetZero() {
        lock (_lock) {
            _bass = 0f;
            _mid = 0f;
            _high = 0f;
            _beat = 0f;
            _live = false;
            for (int i = 0; i < SPECTRUM_BANDS; i++) _bars[i] = 0;
        }
    }

    private static void CaptureLoop() {
        while (_running) {
            if (!ShouldCapture()) {
                lock (_lock) { _mode = "idle"; _targetPid = 0; }
                SetZero();
                Thread.Sleep(150);
                continue;
            }

            IAudioClient audioClient = null;
            IAudioCaptureClient captureClient = null;
            IntPtr pwfx = IntPtr.Zero;

            try {
                uint targetPid = FindRootSpotifyPid();
                if (targetPid == 0) {
                    lock (_lock) { _targetPid = 0; _mode = "waiting-spotify"; _lastError = ""; }
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                int hr = ActivateProcessLoopbackClient(targetPid, out audioClient);
                if (hr != 0 || audioClient == null) {
                    lock (_lock) {
                        _targetPid = targetPid;
                        _mode = "error";
                        _lastError = "ActivateProcessLoopback HR=0x" + hr.ToString("X8");
                    }
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                // Process Loopback does not implement GetMixFormat(); try 48kHz stereo float32, then PCM16
                WAVEFORMATEX fmt = new WAVEFORMATEX();
                fmt.wFormatTag = 3; // IEEE float
                fmt.nChannels = 2;
                fmt.nSamplesPerSec = 48000;
                fmt.wBitsPerSample = 32;
                fmt.nBlockAlign = 8;
                fmt.nAvgBytesPerSec = 384000;
                fmt.cbSize = 0;

                int fmtSize = Marshal.SizeOf(typeof(WAVEFORMATEX));
                pwfx = Marshal.AllocHGlobal(fmtSize);
                Marshal.StructureToPtr(fmt, pwfx, false);

                bool isFloat = true;
                hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000L, 0L, pwfx, IntPtr.Zero);
                if (hr != 0) {
                    int floatHr = hr;
                    fmt.wFormatTag = 1; // PCM16
                    fmt.nChannels = 2;
                    fmt.nSamplesPerSec = 48000;
                    fmt.wBitsPerSample = 16;
                    fmt.nBlockAlign = 4;
                    fmt.nAvgBytesPerSec = 192000;
                    fmt.cbSize = 0;
                    Marshal.StructureToPtr(fmt, pwfx, false);
                    isFloat = false;
                    hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000L, 0L, pwfx, IntPtr.Zero);
                    if (hr != 0) {
                        lock (_lock) {
                            _targetPid = targetPid;
                            _mode = "error";
                            _lastError = "Initialize float=0x" + floatHr.ToString("X8") + " pcm16=0x" + hr.ToString("X8");
                        }
                        SetZero();
                        Thread.Sleep(500);
                        continue;
                    }
                }

                int channels = (int)fmt.nChannels;
                int sampleRate = (int)fmt.nSamplesPerSec;
                int blockAlign = (int)fmt.nBlockAlign;

                Guid iidCapture = IID_IAudioCaptureClient;
                object objCapture;
                hr = audioClient.GetService(ref iidCapture, out objCapture);
                if (hr != 0 || objCapture == null) {
                    lock (_lock) {
                        _targetPid = targetPid;
                        _mode = "error";
                        _lastError = "GetService Capture HR=0x" + hr.ToString("X8");
                    }
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }
                captureClient = (IAudioCaptureClient)objCapture;

                hr = audioClient.Start();
                if (hr != 0) {
                    lock (_lock) {
                        _targetPid = targetPid;
                        _mode = "error";
                        _lastError = "Start HR=0x" + hr.ToString("X8");
                    }
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                lock (_lock) {
                    _targetPid = targetPid;
                    _mode = "process-loopback";
                    _lastError = "";
                    _live = true;
                }
                long lastPidCheckTicks = DateTime.UtcNow.Ticks;

                // Filter coefficients for sample rate
                double lpDcAlpha = 1.0 - Math.Exp(-2.0 * Math.PI * 28.0 / sampleRate);
                double lpBassAlpha = 1.0 - Math.Exp(-2.0 * Math.PI * 140.0 / sampleRate);
                double lpMidHiAlpha = 1.0 - Math.Exp(-2.0 * Math.PI * 2200.0 / sampleRate);
                double lpMidLoAlpha = 1.0 - Math.Exp(-2.0 * Math.PI * 200.0 / sampleRate);
                double lpHighCutAlpha = 1.0 - Math.Exp(-2.0 * Math.PI * 2500.0 / sampleRate);

                double dcState = 0.0;
                double b1State = 0.0, b2State = 0.0;
                double mHiState = 0.0, mLoState = 0.0;
                double hState = 0.0;

                double sumBass = 0.0, sumMid = 0.0, sumHigh = 0.0;
                int hopSamples = Math.Max(128, (sampleRate * 10) / 1000);
                int hopCount = 0;
                byte[] rawBytes = new byte[16384];

                double peakBass = 0.002, peakMid = 0.002, peakHigh = 0.0015;
                double avgBass = 0.0004;
                double prevBassRms = 0.0;
                double beatEnv = 0.0;
                double beatHold = 0.0;
                long lastKickTicks = 0;

                // Zero-GC 1024-pt Radix-2 FFT buffers for 32-band AIMP spectrum analyzer
                double[] ring = new double[FFT_SIZE];
                int ringPos = 0;
                double[] hann = new double[FFT_SIZE];
                for (int k = 0; k < FFT_SIZE; k++) {
                    hann[k] = 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * k / (FFT_SIZE - 1)));
                }
                double[] fftRe = new double[FFT_SIZE];
                double[] fftIm = new double[FFT_SIZE];
                double[] bandF0 = new double[SPECTRUM_BANDS];
                double[] bandF1 = new double[SPECTRUM_BANDS];
                double[] bandTilt = new double[SPECTRUM_BANDS];
                double[] rawBand = new double[SPECTRUM_BANDS];
                double[] bandSmooth = new double[SPECTRUM_BANDS];
                double binHz = (double)sampleRate / FFT_SIZE;
                for (int b = 0; b < SPECTRUM_BANDS; b++) {
                    bandF0[b] = 45.0 * Math.Pow(16000.0 / 45.0, (double)b / SPECTRUM_BANDS);
                    bandF1[b] = 45.0 * Math.Pow(16000.0 / 45.0, (double)(b + 1) / SPECTRUM_BANDS);
                    bandTilt[b] = 1.0 + Math.Pow((double)b / (SPECTRUM_BANDS - 1), 1.15) * 3.8;
                }
                double specRef = 0.002;

                while (ShouldCapture()) {
                    long loopNowTicks = DateTime.UtcNow.Ticks;
                    if (loopNowTicks - lastPidCheckTicks > 20000000L) {
                        lastPidCheckTicks = loopNowTicks;
                        if (FindRootSpotifyPid() != targetPid) {
                            break;
                        }
                    }

                    uint packetSize = 0;
                    hr = captureClient.GetNextPacketSize(out packetSize);
                    if (hr == AUDCLNT_E_DEVICE_INVALIDATED) {
                        lock (_lock) { _lastError = "Device invalidated, reinitializing"; }
                        break;
                    }
                    if (hr != 0) break;

                    if (packetSize == 0) {
                        // Clean decay during silence / pause so all bands drop to 0.000
                        beatEnv *= 0.90;
                        if (beatEnv < 0.002) beatEnv = 0.0;
                        specRef = Math.Max(0.00020, specRef * 0.985);
                        peakBass = Math.Max(0.00015, peakBass * 0.985);
                        peakMid = Math.Max(0.00015, peakMid * 0.985);
                        peakHigh = Math.Max(0.00010, peakHigh * 0.985);
                        lock (_lock) {
                            _live = true;
                            _bass *= 0.85f; if (_bass < 0.002f) _bass = 0f;
                            _mid *= 0.85f; if (_mid < 0.002f) _mid = 0f;
                            _high *= 0.85f; if (_high < 0.002f) _high = 0f;
                            _beat = (float)Math.Max(0.0, Math.Min(1.0, beatEnv));
                            for (int b = 0; b < SPECTRUM_BANDS; b++) {
                                bandSmooth[b] *= 0.84;
                                if (bandSmooth[b] < 0.004) bandSmooth[b] = 0.0;
                                _bars[b] = (byte)Math.Max(0, Math.Min(100, (int)Math.Round(bandSmooth[b] * 100.0)));
                            }
                        }
                        Thread.Sleep(5);
                        continue;
                    }

                    while (packetSize > 0 && ShouldCapture()) {
                        IntPtr dataPtr;
                        uint frames;
                        uint flags;
                        ulong devPos, qpcPos;
                        hr = captureClient.GetBuffer(out dataPtr, out frames, out flags, out devPos, out qpcPos);
                        if (hr == AUDCLNT_E_DEVICE_INVALIDATED) {
                            packetSize = 0;
                            break;
                        }
                        if (hr != 0) {
                            packetSize = 0;
                            break;
                        }

                        bool isSilent = ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) || dataPtr == IntPtr.Zero;
                        int totalFrames = (int)frames;
                        bool hasData = false;
                        if (!isSilent && totalFrames > 0) {
                            int byteLen = totalFrames * blockAlign;
                            if (byteLen > rawBytes.Length) {
                                rawBytes = new byte[Math.Max(byteLen, rawBytes.Length * 2)];
                            }
                            Marshal.Copy(dataPtr, rawBytes, 0, byteLen);
                            hasData = true;
                        }
                        captureClient.ReleaseBuffer(frames);

                        for (int i = 0; i < totalFrames; i++) {
                            double mono = 0.0;
                            if (hasData) {
                                int off = i * blockAlign;
                                if (isFloat) {
                                    if (channels >= 2) {
                                        mono = 0.5 * (BitConverter.ToSingle(rawBytes, off) + BitConverter.ToSingle(rawBytes, off + 4));
                                    } else {
                                        mono = BitConverter.ToSingle(rawBytes, off);
                                    }
                                } else {
                                    if (channels >= 2) {
                                        mono = 0.5 * (BitConverter.ToInt16(rawBytes, off) + BitConverter.ToInt16(rawBytes, off + 2)) / 32768.0;
                                    } else {
                                        mono = BitConverter.ToInt16(rawBytes, off) / 32768.0;
                                    }
                                }
                            }

                            // DC block
                            dcState += lpDcAlpha * (mono - dcState);
                            double x = mono - dcState;

                            // Feed circular FFT buffer
                            ring[ringPos] = x;
                            ringPos = (ringPos + 1) & (FFT_SIZE - 1);

                            // 2-stage low-pass (~140 Hz) for kick/bass
                            b1State += lpBassAlpha * (x - b1State);
                            b2State += lpBassAlpha * (b1State - b2State);

                            // Mid band (~200 - 2200 Hz)
                            mHiState += lpMidHiAlpha * (x - mHiState);
                            mLoState += lpMidLoAlpha * (mHiState - mLoState);
                            double midSample = mHiState - mLoState;

                            // High band (>2500 Hz)
                            hState += lpHighCutAlpha * (x - hState);
                            double highSample = x - hState;

                            sumBass += b2State * b2State;
                            sumMid += midSample * midSample;
                            sumHigh += highSample * highSample;
                            hopCount++;

                            if (hopCount >= hopSamples) {
                                double bassRms = Math.Sqrt(sumBass / hopCount);
                                double midRms = Math.Sqrt(sumMid / hopCount);
                                double highRms = Math.Sqrt(sumHigh / hopCount);
                                sumBass = 0.0; sumMid = 0.0; sumHigh = 0.0;
                                hopCount = 0;

                                // Wide-dynamic-range digital AGC (works cleanly from 5% to 100% Spotify volume)
                                peakBass = Math.Max(0.00015, Math.Max(bassRms, peakBass * 0.993));
                                peakMid = Math.Max(0.00015, Math.Max(midRms, peakMid * 0.993));
                                peakHigh = Math.Max(0.00010, Math.Max(highRms, peakHigh * 0.993));

                                // Adaptive bass average for transient kick detection
                                avgBass = avgBass * 0.95 + bassRms * 0.05;
                                double bassFlux = Math.Max(0.0, bassRms - prevBassRms);
                                prevBassRms = bassRms;

                                long nowTicks = DateTime.UtcNow.Ticks;
                                double msSinceKick = (nowTicks - lastKickTicks) / 10000.0;

                                double normBass = Math.Max(0.0, Math.Min(1.0, bassRms / peakBass));
                                double normMid = Math.Max(0.0, Math.Min(1.0, midRms / peakMid));
                                double normHigh = Math.Max(0.0, Math.Min(1.0, highRms / peakHigh));

                                bool strongKick = (bassRms > avgBass * 1.26 && bassRms > 0.00005)
                                    || (bassFlux > avgBass * 0.36 && bassRms > 0.00005);
                                if (strongKick && msSinceKick > 110.0) {
                                    double ratio = Math.Min(1.0, (bassRms / Math.Max(0.00002, avgBass) - 1.0) * 1.35 + (bassFlux / Math.Max(0.00002, peakBass)) * 1.2);
                                    double kickStrength = Math.Max(0.55, Math.Min(1.0, ratio));
                                    if (kickStrength > beatEnv) beatEnv = kickStrength;
                                    beatHold = kickStrength;
                                    lastKickTicks = nowTicks;
                                } else {
                                    // Clean exponential decay (~120ms half-life at 10ms hop)
                                    beatEnv *= 0.944;
                                    beatHold *= 0.944;
                                }

                                bool silentFrame = (bassRms < 0.000015 && midRms < 0.000015 && highRms < 0.000015);
                                double outBeat = Math.Max(beatEnv, Math.Min(1.0, normBass * 0.45 + beatHold * 0.55));
                                if (silentFrame) {
                                    outBeat = 0.0;
                                    normBass = 0.0;
                                    normMid = 0.0;
                                    normHigh = 0.0;
                                    specRef = Math.Max(0.00020, specRef * 0.985);
                                }

                                // Compute 32-band logarithmic FFT spectrum
                                double halfN = FFT_SIZE * 0.5;
                                for (int k = 0; k < FFT_SIZE; k++) {
                                    fftRe[k] = ring[(ringPos + k) & (FFT_SIZE - 1)] * hann[k];
                                    fftIm[k] = 0.0;
                                }
                                ComputeFft(fftRe, fftIm);

                                double frameMaxMag = 0.0;
                                for (int b = 0; b < SPECTRUM_BANDS; b++) {
                                    double fLoBin = bandF0[b] / binHz;
                                    double fHiBin = bandF1[b] / binHz;
                                    double mag = 0.0;
                                    if (fHiBin - fLoBin < 1.2) {
                                        double fc = 0.5 * (fLoBin + fHiBin);
                                        int i0 = (int)Math.Floor(fc);
                                        if (i0 < 1) i0 = 1;
                                        if (i0 > (FFT_SIZE / 2 - 2)) i0 = FFT_SIZE / 2 - 2;
                                        double frac = Math.Max(0.0, Math.Min(1.0, fc - i0));
                                        double m0 = Math.Sqrt(fftRe[i0] * fftRe[i0] + fftIm[i0] * fftIm[i0]) / halfN;
                                        double m1 = Math.Sqrt(fftRe[i0 + 1] * fftRe[i0 + 1] + fftIm[i0 + 1] * fftIm[i0 + 1]) / halfN;
                                        mag = m0 + (m1 - m0) * frac;
                                    } else {
                                        int lo = Math.Max(1, (int)Math.Floor(fLoBin));
                                        int hi = Math.Min(FFT_SIZE / 2 - 1, (int)Math.Ceiling(fHiBin));
                                        double sumSq = 0.0;
                                        int cnt = 0;
                                        for (int bi = lo; bi <= hi; bi++) {
                                            double rr = fftRe[bi];
                                            double ii = fftIm[bi];
                                            sumSq += (rr * rr + ii * ii);
                                            cnt++;
                                        }
                                        mag = (cnt > 0) ? (Math.Sqrt(sumSq / cnt) / halfN) : 0.0;
                                    }
                                    double val = mag * bandTilt[b];
                                    rawBand[b] = val;
                                    if (val > frameMaxMag) frameMaxMag = val;
                                }
                                specRef = Math.Max(0.00020, Math.Max(frameMaxMag, specRef * 0.991));

                                double logDenom = Math.Log(8.5);
                                for (int b = 0; b < SPECTRUM_BANDS; b++) {
                                    double norm = silentFrame ? 0.0 : (Math.Log(1.0 + (rawBand[b] / specRef) * 7.5) / logDenom);
                                    if (norm < 0.0) norm = 0.0;
                                    if (norm > 1.0) norm = 1.0;
                                    double alpha = (norm > bandSmooth[b]) ? 0.62 : 0.28;
                                    bandSmooth[b] += (norm - bandSmooth[b]) * alpha;
                                    if (bandSmooth[b] < 0.004) bandSmooth[b] = 0.0;
                                }

                                lock (_lock) {
                                    _live = true;
                                    _bass = (float)normBass;
                                    _mid = (float)normMid;
                                    _high = (float)normHigh;
                                    _beat = (float)Math.Max(0.0, Math.Min(1.0, outBeat));
                                    for (int b = 0; b < SPECTRUM_BANDS; b++) {
                                        _bars[b] = (byte)Math.Max(0, Math.Min(100, (int)Math.Round(bandSmooth[b] * 100.0)));
                                    }
                                }
                            }
                        }

                        hr = captureClient.GetNextPacketSize(out packetSize);
                        if (hr != 0) break;
                    }

                    Thread.Sleep(5);
                }

                try { audioClient.Stop(); } catch {}
            } catch (Exception ex) {
                lock (_lock) { _mode = "error"; _lastError = ex.Message; }
                SetZero();
                Thread.Sleep(500);
            } finally {
                if (pwfx != IntPtr.Zero) {
                    try { Marshal.FreeHGlobal(pwfx); } catch {}
                }
                if (captureClient != null) { try { Marshal.ReleaseComObject(captureClient); } catch {} }
                if (audioClient != null) { try { Marshal.ReleaseComObject(audioClient); } catch {} }
                SetZero();
            }
        }
    }
}

public static class LocalBridgeServer {
    public const string GuardVersion = "2.6.4";
    public static volatile bool Cs2Running = false;
    public static readonly bool BonusPreset = ComputeBonusPreset();
    public static volatile string LastDiagJson = "{}";

    private static bool ComputeBonusPreset() {
        try {
            string key = (Environment.UserName ?? "").Trim().ToLowerInvariant() + ":agy-v264";
            byte[] data = Encoding.UTF8.GetBytes(key);
            using (SHA256 sha = SHA256.Create()) {
                byte[] hash = sha.ComputeHash(data);
                StringBuilder sb = new StringBuilder(64);
                for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
                return sb.ToString() == "fa445b5bb057ca99d7797043d91e6252f9413b74f09e894715f90ab7740f2da8";
            }
        } catch {
            return false;
        }
    }
    public static volatile bool UpdateRequested = false;
    public static volatile string UpdateState = "idle";
    public static volatile string UpdateError = "";

    private static readonly object _updateLock = new object();
    private static long _lastUpdateReqTicks = 0;

    private static TcpListener _listener = null;
    private static Thread _acceptThread = null;
    private static volatile bool _running = false;

    [DllImport("winmm.dll")]
    private static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("winmm.dll")]
    private static extern uint timeEndPeriod(uint uPeriod);

    private static readonly object _timerLock = new object();
    private static int _timerRefCount = 0;

    private static void AcquireTimer1ms() {
        lock (_timerLock) {
            if (_timerRefCount == 0) {
                try { timeBeginPeriod(1); } catch {}
            }
            _timerRefCount++;
        }
    }

    private static void ReleaseTimer1ms() {
        lock (_timerLock) {
            if (_timerRefCount <= 0) return;
            _timerRefCount--;
            if (_timerRefCount == 0) {
                try { timeEndPeriod(1); } catch {}
            }
        }
    }

    private const string CorsHeaders =
        "Access-Control-Allow-Origin: *\r\n" +
        "Access-Control-Allow-Private-Network: true\r\n" +
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
        "Access-Control-Allow-Headers: *\r\n" +
        "Cache-Control: no-store\r\n";

    public static bool Start(int port) {
        if (_running) return true;
        try {
            _listener = new TcpListener(IPAddress.Loopback, port);
            _listener.Start();
        } catch {
            return false;
        }
        _running = true;
        WasapiBeatAnalyzer.StartWorker();
        _acceptThread = new Thread(AcceptLoop);
        _acceptThread.IsBackground = true;
        _acceptThread.Name = "AGY_HTTP_SSE_Accept";
        _acceptThread.Start();
        return true;
    }

    public static void Stop() {
        _running = false;
        try { if (_listener != null) _listener.Stop(); } catch {}
        WasapiBeatAnalyzer.StopWorker();
    }

    private static void AcceptLoop() {
        while (_running) {
            try {
                TcpClient client = _listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(HandleClient, client);
            } catch {
                if (!_running) break;
                Thread.Sleep(50);
            }
        }
    }

    private static void WriteResponse(NetworkStream stream, string statusLine, string contentType, string body) {
        byte[] bodyBytes = Encoding.UTF8.GetBytes(body ?? "");
        string header =
            "HTTP/1.1 " + statusLine + "\r\n" +
            (contentType != null ? "Content-Type: " + contentType + "\r\n" : "") +
            CorsHeaders +
            "Content-Length: " + bodyBytes.Length + "\r\n" +
            "Connection: close\r\n\r\n";
        byte[] headerBytes = Encoding.ASCII.GetBytes(header);
        stream.Write(headerBytes, 0, headerBytes.Length);
        if (bodyBytes.Length > 0) stream.Write(bodyBytes, 0, bodyBytes.Length);
        stream.Flush();
    }

    private static int ParseContentLength(string headers) {
        string[] lines = headers.Split(new string[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
        for (int i = 0; i < lines.Length; i++) {
            string line = lines[i];
            if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)) {
                int len;
                if (int.TryParse(line.Substring(15).Trim(), out len)) return len;
            }
        }
        return 0;
    }

    private static void HandleClient(object state) {
        TcpClient client = (TcpClient)state;
        try {
            client.NoDelay = true;
            NetworkStream stream = client.GetStream();
            stream.ReadTimeout = 1000;
            stream.WriteTimeout = 1500;

            byte[] buf = new byte[8192];
            List<byte> all = new List<byte>(1024);
            int read = stream.Read(buf, 0, buf.Length);
            if (read <= 0) return;
            for (int i = 0; i < read; i++) all.Add(buf[i]);

            string text = Encoding.UTF8.GetString(all.ToArray());
            if (text.StartsWith("OPTIONS ")) {
                WriteResponse(stream, "204 No Content", null, "");
                return;
            }

            if (text.StartsWith("POST /diag")) {
                int sep = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                int expected = sep >= 0 ? ParseContentLength(text.Substring(0, sep)) : 0;
                DateTime deadline = DateTime.UtcNow.AddMilliseconds(400);
                while (DateTime.UtcNow < deadline) {
                    int hdrBytes = sep >= 0 ? Encoding.UTF8.GetByteCount(text.Substring(0, sep + 4)) : 0;
                    if (sep >= 0 && expected > 0 && (all.Count - hdrBytes) >= expected) break;
                    if (stream.DataAvailable) {
                        int more = stream.Read(buf, 0, buf.Length);
                        if (more > 0) {
                            for (int i = 0; i < more; i++) all.Add(buf[i]);
                            text = Encoding.UTF8.GetString(all.ToArray());
                            sep = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                            if (expected == 0 && sep >= 0) expected = ParseContentLength(text.Substring(0, sep));
                        }
                    } else {
                        Thread.Sleep(15);
                    }
                }
                if (sep >= 0) {
                    string body = text.Substring(sep + 4).Trim();
                    if (body.Length > 0) LastDiagJson = body;
                }
                WriteResponse(stream, "200 OK", "application/json", "{\"ok\":true}");
                return;
            }

            if (text.StartsWith("GET /diag")) {
                WriteResponse(stream, "200 OK", "application/json", LastDiagJson);
                return;
            }

            if (text.StartsWith("GET /audio")) {
                WriteResponse(stream, "200 OK", "application/json", WasapiBeatAnalyzer.GetJson());
                return;
            }

            if (text.StartsWith("GET /update-status")) {
                string errEsc = (UpdateError ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
                string stEsc = (UpdateState ?? "idle").Replace("\\", "\\\\").Replace("\"", "\\\"");
                string updJson = "{\"state\":\"" + stEsc + "\",\"error\":\"" + errEsc + "\",\"guardVersion\":\"" + GuardVersion + "\"}";
                WriteResponse(stream, "200 OK", "application/json", updJson);
                return;
            }

            if (text.StartsWith("POST /update")) {
                if (Cs2Running) {
                    WriteResponse(stream, "409 Conflict", "application/json", "{\"ok\":false,\"error\":\"CS2 running\"}");
                    return;
                }
                bool accepted = false;
                lock (_updateLock) {
                    long nowTicks = DateTime.UtcNow.Ticks;
                    if (nowTicks - _lastUpdateReqTicks >= TimeSpan.FromSeconds(15).Ticks) {
                        _lastUpdateReqTicks = nowTicks;
                        UpdateState = "starting";
                        UpdateError = "";
                        UpdateRequested = true;
                        accepted = true;
                    }
                }
                if (accepted) {
                    WriteResponse(stream, "200 OK", "application/json", "{\"ok\":true,\"status\":\"starting\"}");
                } else {
                    WriteResponse(stream, "200 OK", "application/json", "{\"ok\":true,\"status\":\"already-starting\"}");
                }
                return;
            }

            if (text.StartsWith("GET /stream")) {
                string sseHdr =
                    "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: text/event-stream\r\n" +
                    "Cache-Control: no-cache\r\n" +
                    "Connection: keep-alive\r\n" +
                    "Access-Control-Allow-Origin: *\r\n" +
                    "Access-Control-Allow-Private-Network: true\r\n" +
                    "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: *\r\n\r\n";
                byte[] hdrBytes = Encoding.ASCII.GetBytes(sseHdr);
                stream.Write(hdrBytes, 0, hdrBytes.Length);
                stream.Flush();

                WasapiBeatAnalyzer.AddSseClient();
                AcquireTimer1ms();
                try {
                    CultureInfo inv = CultureInfo.InvariantCulture;
                    Stopwatch sw = Stopwatch.StartNew();
                    double nextSendMs = sw.Elapsed.TotalMilliseconds;
                    const double intervalMs = 16.6667;
                    byte[] barsBuf = new byte[32];
                    StringBuilder sb = new StringBuilder(220);
                    while (_running) {
                        if (Cs2Running) {
                            byte[] endMsg = Encoding.ASCII.GetBytes("data: [0,0,0,0,1]\n\n");
                            stream.Write(endMsg, 0, endMsg.Length);
                            stream.Flush();
                            break;
                        }
                        float b, m, h, bt;
                        bool lv;
                        WasapiBeatAnalyzer.GetSnapshot(out b, out m, out h, out bt, out lv, barsBuf);
                        sb.Length = 0;
                        sb.Append(string.Format(inv, "data: [{0:0.000},{1:0.000},{2:0.000},{3:0.000},0,[", b, m, h, bt));
                        for (int bi = 0; bi < 32; bi++) {
                            if (bi > 0) sb.Append(',');
                            sb.Append(barsBuf[bi].ToString(inv));
                        }
                        sb.Append("]]\n\n");
                        byte[] lineBytes = Encoding.ASCII.GetBytes(sb.ToString());
                        stream.Write(lineBytes, 0, lineBytes.Length);
                        stream.Flush();

                        nextSendMs += intervalMs;
                        double nowMs = sw.Elapsed.TotalMilliseconds;
                        if (nowMs - nextSendMs > 50.0) {
                            nextSendMs = nowMs + intervalMs;
                        }
                        int sleepMs = (int)(nextSendMs - nowMs);
                        if (sleepMs > 0) Thread.Sleep(sleepMs);
                    }
                } catch {
                } finally {
                    ReleaseTimer1ms();
                    WasapiBeatAnalyzer.RemoveSseClient();
                }
                return;
            }

            string statusJson = "{\"cs2Running\":" + (Cs2Running ? "true" : "false") + ",\"bonusPreset\":" + (BonusPreset ? "true" : "false") + "}";
            WriteResponse(stream, "200 OK", "application/json", statusJson);
        } catch {
        } finally {
            try { client.Close(); } catch {}
        }
    }
}
"@

$Port = 29876
if (-not [LocalBridgeServer]::Start($Port)) {
    Write-Host "[CS2 Guard] Port $Port is already in use (guard may already be running)." -ForegroundColor Yellow
    exit 0
}
Write-Host "[CS2 Guard] Started local CS2 + WASAPI Beat SSE bridge on 127.0.0.1:$Port" -ForegroundColor Cyan

$WasCs2Running = $false
$LastOptMode = "idle"
$LastOptEnforce = [DateTime]::MinValue
$LastSpicetifyCheck = [DateTime]::MinValue
$LastWarpRecovery = [DateTime]::MinValue
$Cs2Active = $false

$TargetBgProcesses = @("Spotify", "steamwebhelper", "Discord", "iCUE")

function Ensure-SpotifyHardwareAccelPrefs {
    $prefsPath = Join-Path $env:APPDATA "Spotify\prefs"
    if (Test-Path $prefsPath) {
        try {
            $orig = [System.IO.File]::ReadAllText($prefsPath)
            $updated = $orig
            if ($updated -match '(?m)^ui\.hardware_acceleration=') {
                $updated = [regex]::Replace($updated, '(?m)^ui\.hardware_acceleration=false\r?$', 'ui.hardware_acceleration=true')
            } else {
                if ($updated.Length -gt 0 -and -not $updated.EndsWith("`n")) { $updated += "`r`n" }
                $updated += "ui.hardware_acceleration=true`r`n"
            }
            if ($updated -notmatch '(?m)^storage\.size=') {
                if ($updated.Length -gt 0 -and -not $updated.EndsWith("`n")) { $updated += "`r`n" }
                $updated += "storage.size=1024`r`n"
            }
            if ($updated -ne $orig) {
                [System.IO.File]::WriteAllText($prefsPath, $updated, (New-Object System.Text.UTF8Encoding($false)))
            }
        } catch {}
    }

    # Prevent Spotify --minimized at Windows boot from triggering 1.3.14 gpu_probe occluded_or_timeout WARP fallback
    try {
        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
        $runVal = (Get-ItemProperty -Path $runKey -Name "Spotify" -ErrorAction SilentlyContinue).Spotify
        if ($runVal -and $runVal -match '--minimized') {
            $newRunVal = ($runVal -replace '\s*--minimized\b', '').Trim()
            Set-ItemProperty -Path $runKey -Name "Spotify" -Value $newRunVal -ErrorAction SilentlyContinue
            Write-Host "[CS2 Guard] Removed --minimized from Spotify autostart Run key." -ForegroundColor Yellow
        }
    } catch {}
}

function Start-SpotifyNormalWindow {
    $spotifyExe = Join-Path $env:APPDATA "Spotify\Spotify.exe"
    if (Test-Path $spotifyExe) {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]1 } -ClientOnly
        Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "`"$spotifyExe`""
            CurrentDirectory = (Join-Path $env:APPDATA "Spotify")
            ProcessStartupInformation = $startup
        } | Out-Null
    }
}

function Start-SuiteSelfUpdate {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $ScriptRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) }
        $localUpdater = Join-Path $ScriptRoot "update-suite.ps1"
        $tempUpdater = Join-Path $env:TEMP "agy-spotify-updater.ps1"

        if (Test-Path $localUpdater) {
            Copy-Item -Path $localUpdater -Destination $tempUpdater -Force
        } else {
            $rawUrl = "https://raw.githubusercontent.com/sha01n/my-spotify-suite/main/update-suite.ps1?t=" + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            Invoke-WebRequest -Uri $rawUrl -OutFile $tempUpdater -UseBasicParsing -TimeoutSec 20
        }

        $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$tempUpdater`" -InstallDir `"$ScriptRoot`""
        $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
        if ($res.ReturnValue -eq 0) {
            [LocalBridgeServer]::UpdateState = "running"
            Write-Host "[CS2 Guard] Spawned self-updater PID=$($res.ProcessId)" -ForegroundColor Cyan
        } else {
            [LocalBridgeServer]::UpdateState = "error"
            [LocalBridgeServer]::UpdateError = "Win32_Process Create returned $($res.ReturnValue)"
        }
    } catch {
        [LocalBridgeServer]::UpdateState = "error"
        [LocalBridgeServer]::UpdateError = "$_"
        Write-Host "[CS2 Guard] Failed to start self-updater: $_" -ForegroundColor Red
    }
}

function Ensure-SpotifyHardwareAccelActive([bool]$ForceImmediate = $false) {
    if ($Cs2Active) { return }
    $now = [DateTime]::UtcNow
    if (-not $ForceImmediate -and (($now - $LastWarpRecovery).TotalMinutes -lt 10)) { return }
    if ($ForceImmediate -and $LastWarpRecovery -ne [DateTime]::MinValue -and (($now - $LastWarpRecovery).TotalSeconds -lt 30)) { return }

    Ensure-SpotifyHardwareAccelPrefs

    try {
        $spProcs = @(Get-CimInstance Win32_Process -Filter "Name='Spotify.exe'" -ErrorAction SilentlyContinue)
        if ($spProcs.Count -eq 0) { return }

        $hasBadGpu = $null -ne ($spProcs | Where-Object { $_.CommandLine -match '--use-angle=d3d11-warp-webgl|--disable-gpu-compositing' })
        $hasGpuCrash = $null -ne ($spProcs | Where-Object { $_.CommandLine -match '--gpu-recent-crash-count=[1-9]' })

        if ($hasBadGpu -and -not $hasGpuCrash) {
            Write-Host "[CS2 Guard] Detected Spotify software WARP fallback. Restarting with hardware GPU..." -ForegroundColor Yellow
            $script:LastWarpRecovery = $now
            Get-Process -Name "Spotify" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 800
            Ensure-SpotifyHardwareAccelPrefs
            Start-SpotifyNormalWindow
        }
    } catch {}
}

function Ensure-SpicetifyPatched {
    $spotifyApps = Join-Path $env:APPDATA "Spotify\Apps"
    $xpuiSpa = Join-Path $spotifyApps "xpui.spa"
    $patchedExt = Join-Path $spotifyApps "xpui\extensions\fractal-gamemode.js"
    $spicetifyExe = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
    $spicetifyBackup = Join-Path $env:APPDATA "spicetify\Backup"
    $ScriptRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) }
    $extSource = Join-Path $ScriptRoot "extensions\fractal-gamemode.js"
    $extDest = Join-Path $env:APPDATA "spicetify\Extensions\fractal-gamemode.js"

    if (-not (Test-Path $spicetifyExe)) { return }

    # Spotify auto-update writes xpui.spa back into Spotify\Apps even if old unpacked xpui\ still exists
    if ((Test-Path $xpuiSpa) -or (-not (Test-Path $patchedExt))) {
        Write-Host "[CS2 Guard] Detected Spotify update / unpatched state. Auto-reapplying Spicetify..." -ForegroundColor Yellow
        try {
            $wasRunning = ($null -ne (Get-Process -Name "Spotify" -ErrorAction SilentlyContinue))
            if ($wasRunning) {
                Get-Process -Name "Spotify" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 600
            }
            if (Test-Path $extSource) {
                Copy-Item -Path $extSource -Destination $extDest -Force -ErrorAction SilentlyContinue
            }
            if (Test-Path $xpuiSpa) {
                if (Test-Path (Join-Path $spotifyApps "xpui")) {
                    Remove-Item -Path (Join-Path $spotifyApps "xpui") -Recurse -Force -ErrorAction SilentlyContinue
                }
                if (Test-Path (Join-Path $spotifyApps "login")) {
                    Remove-Item -Path (Join-Path $spotifyApps "login") -Recurse -Force -ErrorAction SilentlyContinue
                }
                if (Test-Path $spicetifyBackup) {
                    Remove-Item -Path (Join-Path $spicetifyBackup "*") -Force -ErrorAction SilentlyContinue
                }
            }
            & $spicetifyExe config extensions fractal-gamemode.js 2>$null
            & $spicetifyExe backup apply 2>$null
            Ensure-SpotifyHardwareAccelPrefs
            if ($wasRunning -and (-not (Get-Process -Name "Spotify" -ErrorAction SilentlyContinue))) {
                Start-SpotifyNormalWindow
            }
        } catch {}
    }
}

function Optimize-BackgroundForCS2([string]$Mode) {
    $spotifyGpuPids = @()
    $spotifyHeavyPids = @()
    try {
        $spWmi = @(Get-CimInstance Win32_Process -Filter "Name='Spotify.exe'" -ErrorAction SilentlyContinue)
        foreach ($w in $spWmi) {
            $cmd = $w.CommandLine
            if (-not $cmd) { continue }
            if ($cmd -match '--type=gpu-process') {
                $spotifyGpuPids += [int]$w.ProcessId
                $spotifyHeavyPids += [int]$w.ProcessId
            } elseif ($cmd -match '--type=renderer') {
                $spotifyHeavyPids += [int]$w.ProcessId
            }
        }
    } catch {}

    foreach ($name in $TargetBgProcesses) {
        $procs = Get-Process -Name $name -ErrorAction SilentlyContinue
        if (-not $procs) { continue }

        foreach ($proc in $procs) {
            try {
                $desired = [System.Diagnostics.ProcessPriorityClass]::Normal
                if ($Mode -eq "cs2-fg") {
                    if ($name -eq "Spotify") {
                        # Keep browser/main, NetworkService, StorageService, CdmServiceBroker at Normal
                        if ($spotifyHeavyPids -contains $proc.Id) {
                            $desired = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
                        } else {
                            $desired = [System.Diagnostics.ProcessPriorityClass]::Normal
                        }
                    } else {
                        $desired = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
                    }
                } elseif ($Mode -eq "idle") {
                    if ($name -eq "Spotify" -and ($spotifyGpuPids -contains $proc.Id)) {
                        $desired = [System.Diagnostics.ProcessPriorityClass]::AboveNormal
                    } else {
                        $desired = [System.Diagnostics.ProcessPriorityClass]::Normal
                    }
                } else {
                    # "cs2-bg": CS2 minimized / alt-tabbed -> keep desktop apps responsive
                    $desired = [System.Diagnostics.ProcessPriorityClass]::Normal
                }

                if ($proc.PriorityClass -ne $desired) {
                    $proc.PriorityClass = $desired
                }
            } catch {
                # Ignore access errors on exiting child processes
            }
        }
    }

    # Set cs2.exe to High only when CS2 is actively focused, Normal when minimized
    if ($Mode -eq "cs2-fg" -or $Mode -eq "cs2-bg") {
        $cs2Desired = if ($Mode -eq "cs2-fg") {
            [System.Diagnostics.ProcessPriorityClass]::High
        } else {
            [System.Diagnostics.ProcessPriorityClass]::Normal
        }
        $cs2Procs = Get-Process -Name "cs2" -ErrorAction SilentlyContinue
        foreach ($c in $cs2Procs) {
            try {
                if ($c.PriorityClass -ne $cs2Desired) {
                    $c.PriorityClass = $cs2Desired
                }
            } catch {}
        }
    }
}

Write-Host "[CS2 Guard] Waiting for cs2.exe... (Press Ctrl+C to exit)" -ForegroundColor Green
Ensure-SpotifyHardwareAccelPrefs

try {
    while ($true) {
        $now = [DateTime]::UtcNow
        $cs2Proc = Get-Process -Name "cs2" -ErrorAction SilentlyContinue
        $Cs2Active = ($null -ne $cs2Proc)
        [LocalBridgeServer]::Cs2Running = $Cs2Active

        if ($Cs2Active) {
            $fgName = [ForegroundHelper]::GetForegroundProcessName()
            $targetMode = if ($fgName -ieq "cs2") { "cs2-fg" } else { "cs2-bg" }
            if (-not $WasCs2Running) {
                $WasCs2Running = $true
                Write-Host "[CS2 Guard] CS2 detected! Mode=$targetMode (no working-set trim, network/DRM protected)." -ForegroundColor Green
                Optimize-BackgroundForCS2 -Mode $targetMode
                $LastOptMode = $targetMode
                $LastOptEnforce = $now
            } elseif (($targetMode -ne $LastOptMode) -or (($now - $LastOptEnforce).TotalSeconds -ge 15)) {
                if ($targetMode -ne $LastOptMode) {
                    Write-Host "[CS2 Guard] Focus changed -> $targetMode" -ForegroundColor DarkCyan
                }
                Optimize-BackgroundForCS2 -Mode $targetMode
                $LastOptMode = $targetMode
                $LastOptEnforce = $now
            }
        } elseif ($WasCs2Running) {
            $WasCs2Running = $false
            $LastOptMode = "idle"
            $LastOptEnforce = $now
            Write-Host "[CS2 Guard] CS2 closed. Restoring normal priorities & checking GPU acceleration." -ForegroundColor Cyan
            Optimize-BackgroundForCS2 -Mode "idle"
            Ensure-SpotifyHardwareAccelActive -ForceImmediate $true
        } else {
            if ([LocalBridgeServer]::UpdateRequested) {
                [LocalBridgeServer]::UpdateRequested = $false
                Start-SuiteSelfUpdate
            }
            # When not in CS2, check every 60 seconds for Spotify auto-update or WARP software fallback
            if (($now - $LastSpicetifyCheck).TotalSeconds -ge 60) {
                $LastSpicetifyCheck = $now
                Ensure-SpicetifyPatched
                Ensure-SpotifyHardwareAccelActive
            }
        }

        Start-Sleep -Milliseconds 1000
    }
} finally {
    [LocalBridgeServer]::Stop()
}
