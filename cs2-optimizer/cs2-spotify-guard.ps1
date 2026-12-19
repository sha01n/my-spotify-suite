# =============================================================================
# CS2 + Background Apps Auto-Optimizer & Game Mode Daemon
# Automatically detects cs2.exe:
#  - Lowers CPU priority (BelowNormal) & trims RAM (EmptyWorkingSet) for
#    Spotify, steamwebhelper, Discord, and lowers iCUE polling priority
#    so they never cause 1% low drops in CS2.
#  - Signals the built-in Spotify extension via 127.0.0.1:29876.
# =============================================================================

Add-Type @"
using System;
using System.Runtime.InteropServices;

public class MemoryTrimmer {
    [DllImport("psapi.dll")]
    public static extern bool EmptyWorkingSet(IntPtr hProcess);
}
"@

$Port = 29876
$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
try {
    $Listener.Start()
    Write-Host "[CS2 Guard] Started local CS2 monitor on 127.0.0.1:$Port" -ForegroundColor Cyan
} catch {
    Write-Host "[CS2 Guard] Port $Port is already in use (guard may already be running)." -ForegroundColor Yellow
    exit 0
}

$WasCs2Running = $false
$LastCheck = [DateTime]::MinValue
$LastTrim = [DateTime]::MinValue
$LastSpicetifyCheck = [DateTime]::MinValue
$LastWarpRecovery = [DateTime]::MinValue
$LastDiagJson = '{}'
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
    $loginSpa = Join-Path $spotifyApps "login.spa"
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
        if (($now - $LastCheck).TotalSeconds -ge 2.5) {
            $LastCheck = $now
            $cs2Proc = Get-Process -Name "cs2" -ErrorAction SilentlyContinue
            $Cs2Active = ($null -ne $cs2Proc)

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
                # Trim RAM every 45 seconds while CS2 is active, enforce priorities every 2.5s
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
        }

        if ($Listener.Pending()) {
            while ($Listener.Pending()) {
                $client = $Listener.AcceptTcpClient()
                try {
                    $stream = $client.GetStream()
                    $stream.ReadTimeout = 200
                    $buffer = New-Object byte[] 8192
                    $reqBytes = New-Object System.Collections.Generic.List[byte]
                    $reqText = ""
                    try {
                        $bytesRead = $stream.Read($buffer, 0, $buffer.Length)
                        if ($bytesRead -gt 0) {
                            for ($i = 0; $i -lt $bytesRead; $i++) { [void]$reqBytes.Add($buffer[$i]) }
                            $reqText = [System.Text.Encoding]::UTF8.GetString($reqBytes.ToArray())
                            if ($reqText.StartsWith("POST /diag")) {
                                $sepIdx = $reqText.IndexOf("`r`n`r`n")
                                $expectedLen = 0
                                if ($reqText -match '(?im)^Content-Length:\s*(\d+)') {
                                    $expectedLen = [int]$matches[1]
                                }
                                $deadline = [DateTime]::UtcNow.AddMilliseconds(250)
                                while ([DateTime]::UtcNow -lt $deadline) {
                                    $headerEndBytes = if ($sepIdx -ge 0) { [System.Text.Encoding]::UTF8.GetByteCount($reqText.Substring(0, $sepIdx + 4)) } else { 0 }
                                    if ($sepIdx -ge 0 -and $expectedLen -gt 0 -and ($reqBytes.Count - $headerEndBytes) -ge $expectedLen) {
                                        break
                                    }
                                    if ($stream.DataAvailable) {
                                        $more = $stream.Read($buffer, 0, $buffer.Length)
                                        if ($more -gt 0) {
                                            for ($i = 0; $i -lt $more; $i++) { [void]$reqBytes.Add($buffer[$i]) }
                                            $reqText = [System.Text.Encoding]::UTF8.GetString($reqBytes.ToArray())
                                            $sepIdx = $reqText.IndexOf("`r`n`r`n")
                                        }
                                    } else {
                                        Start-Sleep -Milliseconds 15
                                    }
                                }
                            }
                        }
                    } catch {}

                    $corsHeaders = "Access-Control-Allow-Origin: *`r`n" +
                                   "Access-Control-Allow-Private-Network: true`r`n" +
                                   "Access-Control-Allow-Methods: GET, POST, OPTIONS`r`n" +
                                   "Access-Control-Allow-Headers: *`r`n" +
                                   "Cache-Control: no-store`r`n"

                    if ($reqText.StartsWith("OPTIONS ")) {
                        $header = "HTTP/1.1 204 No Content`r`n" +
                                  $corsHeaders +
                                  "Content-Length: 0`r`n" +
                                  "Connection: close`r`n`r`n"
                        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                        $stream.Write($headerBytes, 0, $headerBytes.Length)
                    } elseif ($reqText.StartsWith("POST /diag")) {
                        $sepIdx = $reqText.IndexOf("`r`n`r`n")
                        if ($sepIdx -ge 0) {
                            $bodyPart = $reqText.Substring($sepIdx + 4).Trim()
                            if ($bodyPart.Length -gt 0) {
                                $LastDiagJson = $bodyPart
                            }
                        }
                        $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
                        $header = "HTTP/1.1 200 OK`r`n" +
                                  "Content-Type: application/json`r`n" +
                                  $corsHeaders +
                                  "Content-Length: $($bodyBytes.Length)`r`n" +
                                  "Connection: close`r`n`r`n"
                        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                        $stream.Write($headerBytes, 0, $headerBytes.Length)
                        $stream.Write($bodyBytes, 0, $bodyBytes.Length)
                    } elseif ($reqText.StartsWith("GET /diag")) {
                        $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($LastDiagJson)
                        $header = "HTTP/1.1 200 OK`r`n" +
                                  "Content-Type: application/json`r`n" +
                                  $corsHeaders +
                                  "Content-Length: $($bodyBytes.Length)`r`n" +
                                  "Connection: close`r`n`r`n"
                        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                        $stream.Write($headerBytes, 0, $headerBytes.Length)
                        $stream.Write($bodyBytes, 0, $bodyBytes.Length)
                    } else {
                        $json = if ($Cs2Active) { '{"cs2Running":true}' } else { '{"cs2Running":false}' }
                        $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($json)
                        $header = "HTTP/1.1 200 OK`r`n" +
                                  "Content-Type: application/json`r`n" +
                                  $corsHeaders +
                                  "Content-Length: $($bodyBytes.Length)`r`n" +
                                  "Connection: close`r`n`r`n"
                        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                        $stream.Write($headerBytes, 0, $headerBytes.Length)
                        $stream.Write($bodyBytes, 0, $bodyBytes.Length)
                    }
                    $stream.Flush()
                } catch {
                } finally {
                    $client.Close()
                }
            }
        } else {
            Start-Sleep -Milliseconds 250
        }
    }
} finally {
    $Listener.Stop()
}
