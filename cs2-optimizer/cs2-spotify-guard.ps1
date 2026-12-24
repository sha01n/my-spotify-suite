# =============================================================================
# CS2 + Background Apps Auto-Optimizer, WASAPI Real-Time Beat Bridge & SSE
# Automatically detects cs2.exe:
#  - Lowers CPU priority (BelowNormal) & trims RAM (EmptyWorkingSet) for
#    Spotify, steamwebhelper, Discord, and lowers iCUE polling priority
#    so they never cause 1% low drops in CS2.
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
using System.Text;
using System.Threading;

public class MemoryTrimmer {
    [DllImport("psapi.dll")]
    public static extern bool EmptyWorkingSet(IntPtr hProcess);
}

public static class WasapiBeatAnalyzer {
    private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator {}

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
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
    private const int CLSCTX_ALL = 23;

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
    private static string _lastError = "";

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
        lock (_lock) {
            bass = _bass;
            mid = _mid;
            high = _high;
            beat = _beat;
            live = _live;
        }
    }

    public static string GetJson() {
        TouchQuery();
        float b, m, h, bt;
        bool lv;
        GetSnapshot(out b, out m, out h, out bt, out lv);
        CultureInfo inv = CultureInfo.InvariantCulture;
        return string.Format(inv,
            "{{\"live\":{0},\"bass\":{1:0.000},\"mid\":{2:0.000},\"high\":{3:0.000},\"beat\":{4:0.000}}}",
            lv ? "true" : "false", b, m, h, bt);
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
        }
    }

    private static void CaptureLoop() {
        while (_running) {
            if (!ShouldCapture()) {
                SetZero();
                Thread.Sleep(150);
                continue;
            }

            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            IAudioClient audioClient = null;
            IAudioCaptureClient captureClient = null;
            IntPtr pwfx = IntPtr.Zero;

            try {
                enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
                int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);
                if (hr != 0 || device == null) {
                    _lastError = "GetDefaultAudioEndpoint HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                Guid iidClient = IID_IAudioClient;
                object objClient;
                hr = device.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out objClient);
                if (hr != 0 || objClient == null) {
                    _lastError = "Activate IAudioClient HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }
                audioClient = (IAudioClient)objClient;

                hr = audioClient.GetMixFormat(out pwfx);
                if (hr != 0 || pwfx == IntPtr.Zero) {
                    _lastError = "GetMixFormat HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                WAVEFORMATEX fmt = (WAVEFORMATEX)Marshal.PtrToStructure(pwfx, typeof(WAVEFORMATEX));
                int channels = Math.Max(1, (int)fmt.nChannels);
                int sampleRate = Math.Max(8000, (int)fmt.nSamplesPerSec);
                int bits = (int)fmt.wBitsPerSample;
                int blockAlign = Math.Max(1, (int)fmt.nBlockAlign);
                bool isFloat = (fmt.wFormatTag == 3 && bits == 32);
                bool isPcm16 = (fmt.wFormatTag == 1 && bits == 16);
                if (fmt.wFormatTag == 0xFFFE && fmt.cbSize >= 22) {
                    int subFormatTag = Marshal.ReadInt32(pwfx, 24);
                    if (subFormatTag == 3 && bits == 32) isFloat = true;
                    else if (subFormatTag == 1 && bits == 16) isPcm16 = true;
                }

                if (!isFloat && !isPcm16) {
                    _lastError = "Unsupported mix format tag=" + fmt.wFormatTag + " bits=" + bits;
                    SetZero();
                    Thread.Sleep(1000);
                    continue;
                }

                // 100ms shared loopback buffer
                hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000L, 0L, pwfx, IntPtr.Zero);
                if (hr != 0) {
                    _lastError = "Initialize HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                Guid iidCapture = IID_IAudioCaptureClient;
                object objCapture;
                hr = audioClient.GetService(ref iidCapture, out objCapture);
                if (hr != 0 || objCapture == null) {
                    _lastError = "GetService Capture HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }
                captureClient = (IAudioCaptureClient)objCapture;

                hr = audioClient.Start();
                if (hr != 0) {
                    _lastError = "Start HR=0x" + hr.ToString("X8");
                    SetZero();
                    Thread.Sleep(500);
                    continue;
                }

                _lastError = "";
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

                double peakBass = 0.05, peakMid = 0.05, peakHigh = 0.04;
                double avgBass = 0.01;
                double prevBassRms = 0.0;
                double beatEnv = 0.0;
                double beatHold = 0.0;
                long lastKickTicks = 0;

                while (ShouldCapture()) {
                    uint packetSize = 0;
                    hr = captureClient.GetNextPacketSize(out packetSize);
                    if (hr == AUDCLNT_E_DEVICE_INVALIDATED) {
                        _lastError = "Device invalidated, reinitializing";
                        break;
                    }
                    if (hr != 0) break;

                    if (packetSize == 0) {
                        // Gentle decay during silence gaps
                        beatEnv *= 0.94;
                        lock (_lock) {
                            _live = true;
                            _beat = (float)Math.Max(0.0, Math.Min(1.0, beatEnv));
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

                                // Slow-decay adaptive AGC peaks
                                peakBass = Math.Max(0.015, Math.Max(bassRms, peakBass * 0.996));
                                peakMid = Math.Max(0.015, Math.Max(midRms, peakMid * 0.995));
                                peakHigh = Math.Max(0.010, Math.Max(highRms, peakHigh * 0.995));

                                // Adaptive bass average for transient kick detection
                                avgBass = avgBass * 0.95 + bassRms * 0.05;
                                double bassFlux = Math.Max(0.0, bassRms - prevBassRms);
                                prevBassRms = bassRms;

                                long nowTicks = DateTime.UtcNow.Ticks;
                                double msSinceKick = (nowTicks - lastKickTicks) / 10000.0;

                                double normBass = Math.Max(0.0, Math.Min(1.0, bassRms / peakBass));
                                double normMid = Math.Max(0.0, Math.Min(1.0, midRms / peakMid));
                                double normHigh = Math.Max(0.0, Math.Min(1.0, highRms / peakHigh));

                                bool strongKick = (bassRms > avgBass * 1.28 && bassRms > 0.004)
                                    || (bassFlux > avgBass * 0.38 && bassRms > 0.004);
                                if (strongKick && msSinceKick > 110.0) {
                                    double ratio = Math.Min(1.0, (bassRms / Math.Max(0.001, avgBass) - 1.0) * 1.35 + (bassFlux / Math.Max(0.001, peakBass)) * 1.2);
                                    double kickStrength = Math.Max(0.55, Math.Min(1.0, ratio));
                                    if (kickStrength > beatEnv) beatEnv = kickStrength;
                                    beatHold = kickStrength;
                                    lastKickTicks = nowTicks;
                                } else {
                                    // Clean exponential decay (~120ms half-life at 10ms hop)
                                    beatEnv *= 0.944;
                                    beatHold *= 0.944;
                                }

                                double outBeat = Math.Max(beatEnv, Math.Min(1.0, normBass * 0.45 + beatHold * 0.55));
                                if (bassRms < 0.001 && midRms < 0.001) {
                                    outBeat = 0.0;
                                    normBass = 0.0;
                                    normMid = 0.0;
                                    normHigh = 0.0;
                                }

                                lock (_lock) {
                                    _live = true;
                                    _bass = (float)normBass;
                                    _mid = (float)normMid;
                                    _high = (float)normHigh;
                                    _beat = (float)Math.Max(0.0, Math.Min(1.0, outBeat));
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
                _lastError = ex.Message;
                SetZero();
                Thread.Sleep(500);
            } finally {
                if (pwfx != IntPtr.Zero) {
                    try { Marshal.FreeCoTaskMem(pwfx); } catch {}
                }
                if (captureClient != null) { try { Marshal.ReleaseComObject(captureClient); } catch {} }
                if (audioClient != null) { try { Marshal.ReleaseComObject(audioClient); } catch {} }
                if (device != null) { try { Marshal.ReleaseComObject(device); } catch {} }
                if (enumerator != null) { try { Marshal.ReleaseComObject(enumerator); } catch {} }
                SetZero();
            }
        }
    }
}

public static class LocalBridgeServer {
    public static volatile bool Cs2Running = false;
    public static volatile string LastDiagJson = "{}";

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
                    while (_running) {
                        if (Cs2Running) {
                            byte[] endMsg = Encoding.ASCII.GetBytes("data: [0,0,0,0,1]\n\n");
                            stream.Write(endMsg, 0, endMsg.Length);
                            stream.Flush();
                            break;
                        }
                        float b, m, h, bt;
                        bool lv;
                        WasapiBeatAnalyzer.GetSnapshot(out b, out m, out h, out bt, out lv);
                        string line = string.Format(inv, "data: [{0:0.000},{1:0.000},{2:0.000},{3:0.000},0]\n\n", b, m, h, bt);
                        byte[] lineBytes = Encoding.ASCII.GetBytes(line);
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

            string statusJson = Cs2Running ? "{\"cs2Running\":true}" : "{\"cs2Running\":false}";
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
$LastTrim = [DateTime]::MinValue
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
            ProcessStartupInformation = $startup
        } | Out-Null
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

function Optimize-BackgroundForCS2([bool]$EnableGameMode, [bool]$DoRamTrim) {
    $spotifyGpuPids = @()
    if (-not $EnableGameMode) {
        try {
            $spotifyGpuPids = @(
                Get-CimInstance Win32_Process -Filter "Name='Spotify.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -match '--type=gpu-process' } |
                ForEach-Object { [int]$_.ProcessId }
            )
        } catch {}
    }

    foreach ($name in $TargetBgProcesses) {
        $procs = Get-Process -Name $name -ErrorAction SilentlyContinue
        if (-not $procs) { continue }

        foreach ($proc in $procs) {
            try {
                if ($EnableGameMode) {
                    $proc.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
                    if ($DoRamTrim) {
                        [void][MemoryTrimmer]::EmptyWorkingSet($proc.Handle)
                    }
                } elseif ($name -eq "Spotify" -and ($spotifyGpuPids -contains $proc.Id)) {
                    $proc.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal
                } else {
                    $proc.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal
                }
            } catch {
                # Ignore access errors on exiting child processes
            }
        }
    }

    # Ensure cs2.exe itself is running at High CPU Priority
    if ($EnableGameMode) {
        $cs2Procs = Get-Process -Name "cs2" -ErrorAction SilentlyContinue
        foreach ($c in $cs2Procs) {
            try {
                if ($c.PriorityClass -ne [System.Diagnostics.ProcessPriorityClass]::High) {
                    $c.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::High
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

        if ($Cs2Active -and -not $WasCs2Running) {
            $WasCs2Running = $true
            $LastTrim = $now
            Write-Host "[CS2 Guard] CS2 detected! Optimizing Spotify, SteamWebHelper, Discord & iCUE..." -ForegroundColor Green
            Optimize-BackgroundForCS2 -EnableGameMode $true -DoRamTrim $true
        } elseif (-not $Cs2Active -and $WasCs2Running) {
            $WasCs2Running = $false
            Write-Host "[CS2 Guard] CS2 closed. Restoring normal priorities & checking GPU acceleration." -ForegroundColor Cyan
            Optimize-BackgroundForCS2 -EnableGameMode $false -DoRamTrim $false
            Ensure-SpotifyHardwareAccelActive -ForceImmediate $true
        } elseif ($Cs2Active) {
            # Trim RAM every 45 seconds while CS2 is active, enforce priorities every 1s
            $trimNow = (($now - $LastTrim).TotalSeconds -ge 45)
            if ($trimNow) { $LastTrim = $now }
            Optimize-BackgroundForCS2 -EnableGameMode $true -DoRamTrim $trimNow
        } else {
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
