# =============================================================================
# My Spotify Suite - Standalone 1-Click Self-Updater (Windows)
# Works BOTH for git clones and ZIP installs (no git required).
# Safe under Windows PowerShell 5.1 and `irm ... | iex`.
# =============================================================================
param(
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RawBase = "https://raw.githubusercontent.com/sha01n/my-spotify-suite/main"
$LogPath = Join-Path $env:TEMP "agy-spotify-update.log"
$IsFileInvocation = -not [string]::IsNullOrWhiteSpace($PSCommandPath)

function Write-UpdateLog([string]$Msg, [string]$Color = "Cyan") {
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "[$ts] $Msg"
    Write-Host $line -ForegroundColor $Color
    try { Add-Content -Path $LogPath -Value $line -Encoding UTF8 } catch {}
}

function Invoke-NativeSafe([string]$Exe, [string[]]$Arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $global:LASTEXITCODE = 0
    try {
        $rawOut = & $Exe @Arguments 2>&1
        $code = $global:LASTEXITCODE
        $text = ($rawOut | ForEach-Object { "$_" }) -join "`n"
        return [PSCustomObject]@{
            ExitCode = if ($null -eq $code) { 0 } else { [int]$code }
            Output   = $text.Trim()
        }
    } finally {
        $ErrorActionPreference = $prev
    }
}

# Resolve target install directory safely
if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { "" }
    if ($scriptDir -and ($scriptDir -notlike "$env:TEMP*") -and (Test-Path (Join-Path $scriptDir "extensions\fractal-gamemode.js"))) {
        $InstallDir = $scriptDir
    } else {
        $InstallDir = Join-Path $env:LOCALAPPDATA "my-spotify-suite"
    }
}

Write-UpdateLog "Starting update -> $InstallDir"

# Ensure directory structure exists
$extDirLocal = Join-Path $InstallDir "extensions"
$guardDirLocal = Join-Path $InstallDir "cs2-optimizer"
New-Item -ItemType Directory -Path $extDirLocal -Force | Out-Null
New-Item -ItemType Directory -Path $guardDirLocal -Force | Out-Null

$StageDir = Join-Path $env:TEMP ("agy-upd-stage-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

try {
    $usedGit = $false
    $gitDir = Join-Path $InstallDir ".git"
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    if ((Test-Path $gitDir) -and $gitCmd) {
        try {
            $stRes = Invoke-NativeSafe -Exe $gitCmd.Source -Arguments @("-C", $InstallDir, "status", "--porcelain")
            if ($stRes.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($stRes.Output)) {
                Write-UpdateLog "Clean git repo detected; trying git fetch + reset..."
                $fetchRes = Invoke-NativeSafe -Exe $gitCmd.Source -Arguments @("-C", $InstallDir, "fetch", "origin", "main")
                if ($fetchRes.ExitCode -eq 0) {
                    $resetRes = Invoke-NativeSafe -Exe $gitCmd.Source -Arguments @("-C", $InstallDir, "reset", "--hard", "origin/main")
                    if ($resetRes.ExitCode -eq 0) {
                        $usedGit = $true
                        Write-UpdateLog "Git update succeeded." "Green"
                    } else {
                        Write-UpdateLog "git reset failed ($($resetRes.Output)); falling back to HTTPS download." "Yellow"
                    }
                } else {
                    Write-UpdateLog "git fetch failed ($($fetchRes.Output)); falling back to HTTPS download." "Yellow"
                }
            } else {
                Write-UpdateLog "Git repo has local changes; falling back to direct HTTPS download." "Yellow"
            }
        } catch {
            Write-UpdateLog "Git update error ($_); falling back to direct HTTPS download." "Yellow"
        }
    }

    if (-not $usedGit) {
        $files = @(
            "version.json",
            "extensions/fractal-gamemode.js",
            "cs2-optimizer/cs2-spotify-guard.ps1",
            "update-suite.ps1",
            "install.ps1",
            "uninstall.ps1"
        )
        $cb = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        foreach ($rel in $files) {
            $url = "$RawBase/$rel`?t=$cb"
            $outFile = Join-Path $StageDir ($rel -replace '/', '\')
            $outParent = Split-Path -Parent $outFile
            if (-not (Test-Path $outParent)) { New-Item -ItemType Directory -Path $outParent -Force | Out-Null }
            Write-UpdateLog "Downloading $rel..."
            Invoke-WebRequest -Uri $url -OutFile $outFile -UseBasicParsing -TimeoutSec 25
        }

        # Integrity checks BEFORE touching any live files
        $stagedJs = Join-Path $StageDir "extensions\fractal-gamemode.js"
        $stagedGuard = Join-Path $StageDir "cs2-optimizer\cs2-spotify-guard.ps1"
        $jsInfo = Get-Item $stagedJs
        $guardInfo = Get-Item $stagedGuard
        $jsHead = [System.IO.File]::ReadAllText($stagedJs)
        $guardBody = [System.IO.File]::ReadAllText($stagedGuard)

        if ($jsInfo.Length -le 50000 -or -not $jsHead.StartsWith("// NAME:")) {
            throw "Integrity check failed for fractal-gamemode.js (size=$($jsInfo.Length))"
        }
        if ($guardInfo.Length -le 10000 -or ($guardBody -notmatch "LocalBridgeServer")) {
            throw "Integrity check failed for cs2-spotify-guard.ps1 (size=$($guardInfo.Length))"
        }
        Write-UpdateLog "Integrity checks passed (JS=$($jsInfo.Length)B, Guard=$($guardInfo.Length)B)." "Green"

        foreach ($rel in $files) {
            $src = Join-Path $StageDir ($rel -replace '/', '\')
            $dst = Join-Path $InstallDir ($rel -replace '/', '\')
            $dstParent = Split-Path -Parent $dst
            if (-not (Test-Path $dstParent)) { New-Item -ItemType Directory -Path $dstParent -Force | Out-Null }
            Copy-Item -Path $src -Destination $dst -Force
        }
        Write-UpdateLog "Copied validated files into $InstallDir." "Green"
    } else {
        $repoJs = Join-Path $InstallDir "extensions\fractal-gamemode.js"
        $repoGuard = Join-Path $InstallDir "cs2-optimizer\cs2-spotify-guard.ps1"
        if ((Get-Item $repoJs).Length -le 50000 -or (Get-Item $repoGuard).Length -le 10000) {
            throw "Post-git integrity check failed."
        }
    }

    # Stop any running old Guard processes BEFORE copying/patching to avoid races
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessId -ne $PID -and $_.CommandLine -like "*cs2-spotify-guard.ps1*"
    } | ForEach-Object {
        Write-UpdateLog "Stopping old guard PID=$($_.ProcessId)"
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 400

    # Resolve Spicetify CLI path
    $spicetifyCandidates = @(
        (Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"),
        (Join-Path $env:APPDATA "spicetify\spicetify.exe")
    )
    $spicetifyExe = ""
    foreach ($cand in $spicetifyCandidates) {
        if ($cand -and (Test-Path $cand)) {
            $spicetifyExe = $cand
            break
        }
    }
    if (-not $spicetifyExe) {
        $spCmd = Get-Command spicetify -ErrorAction SilentlyContinue
        if ($spCmd) { $spicetifyExe = $spCmd.Source }
    }
    if (-not $spicetifyExe) {
        Write-UpdateLog "Downloading Spicetify CLI..."
        $spicetifyDir = Join-Path $env:LOCALAPPDATA "spicetify"
        New-Item -ItemType Directory -Path $spicetifyDir -Force | Out-Null
        $relInfo = Invoke-RestMethod -Uri "https://api.github.com/repos/spicetify/cli/releases/latest" -UseBasicParsing -TimeoutSec 20
        $asset = $relInfo.assets | Where-Object { $_.name -like "*windows-x64.zip" } | Select-Object -First 1
        if (-not $asset) { throw "Could not find windows-x64.zip in latest Spicetify release." }
        $zipPath = Join-Path $spicetifyDir "spicetify.zip"
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipPath -UseBasicParsing -TimeoutSec 40
        Expand-Archive -Path $zipPath -DestinationPath $spicetifyDir -Force
        Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue
        $spicetifyExe = Join-Path $spicetifyDir "spicetify.exe"
    }
    Write-UpdateLog "Using Spicetify CLI: $spicetifyExe"

    # Resolve actual Spicetify config path & Extensions folder
    $cfgRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("-c")
    $configPath = if ($cfgRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($cfgRes.Output)) {
        ($cfgRes.Output -split "`n" | Select-Object -Last 1).Trim()
    } else {
        Join-Path $env:APPDATA "spicetify\config-xpui.ini"
    }
    $configRoot = Split-Path -Parent $configPath
    $spicetifyExtDir = Join-Path $configRoot "Extensions"
    if (-not (Test-Path $spicetifyExtDir)) {
        New-Item -ItemType Directory -Path $spicetifyExtDir -Force | Out-Null
    }
    $extSource = Join-Path $InstallDir "extensions\fractal-gamemode.js"
    $extDest = Join-Path $spicetifyExtDir "fractal-gamemode.js"
    Copy-Item -Path $extSource -Destination $extDest -Force
    Write-UpdateLog "Updated Spicetify extension: $extDest"

    # Read spotify_path from config-xpui.ini if present
    $spotifyDir = Join-Path $env:APPDATA "Spotify"
    if (Test-Path $configPath) {
        try {
            $iniText = [System.IO.File]::ReadAllText($configPath)
            $mPath = [regex]::Match($iniText, '(?m)^spotify_path\s*=\s*(.+?)\r?$')
            if ($mPath.Success -and -not [string]::IsNullOrWhiteSpace($mPath.Groups[1].Value)) {
                $candDir = $mPath.Groups[1].Value.Trim()
                if (Test-Path $candDir) { $spotifyDir = $candDir }
            }
        } catch {}
    }

    # Stop Spotify cleanly and wait up to 5 seconds so no file locks remain
    Write-UpdateLog "Closing Spotify..."
    Stop-Process -Name "Spotify" -Force -ErrorAction SilentlyContinue
    $waitDeadline = [DateTime]::UtcNow.AddSeconds(5)
    while ([DateTime]::UtcNow -lt $waitDeadline) {
        if (-not (Get-Process -Name "Spotify" -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 250
    }

    # Configure extension and apply Spicetify (with safe restore/backup/upgrade fallbacks)
    $cfgExtRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("config", "extensions", "fractal-gamemode.js")
    if ($cfgExtRes.ExitCode -ne 0) {
        Write-UpdateLog "spicetify config warning (code=$($cfgExtRes.ExitCode)): $($cfgExtRes.Output)" "Yellow"
    }

    Write-UpdateLog "Running spicetify apply..."
    $applyRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("apply")
    if ($applyRes.ExitCode -ne 0) {
        Write-UpdateLog "spicetify apply failed (code=$($applyRes.ExitCode)): $($applyRes.Output)" "Yellow"
        Write-UpdateLog "Trying spicetify restore + backup apply..." "Yellow"
        $rstRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("restore")
        if ($rstRes.Output) { Write-UpdateLog "restore: $($rstRes.Output)" "DarkGray" }
        $baRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("backup", "apply")
        if ($baRes.ExitCode -ne 0) {
            Write-UpdateLog "backup apply failed (code=$($baRes.ExitCode)): $($baRes.Output)" "Yellow"
            Write-UpdateLog "Trying spicetify upgrade + restore + backup apply..." "Yellow"
            $upgRes = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("upgrade")
            if ($upgRes.Output) { Write-UpdateLog "upgrade: $($upgRes.Output)" "DarkGray" }
            $rstRes2 = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("restore")
            if ($rstRes2.Output) { Write-UpdateLog "restore(2): $($rstRes2.Output)" "DarkGray" }
            $baRes2 = Invoke-NativeSafe -Exe $spicetifyExe -Arguments @("backup", "apply")
            if ($baRes2.ExitCode -ne 0) {
                throw "spicetify backup apply failed (code=$($baRes2.ExitCode)): $($baRes2.Output)"
            }
        }
    }
    Write-UpdateLog "Spicetify patch applied successfully." "Green"

    # Verify patched extension inside Spotify's xpui folder contains expected SUITE_VERSION
    $patchedExt = Join-Path $spotifyDir "Apps\xpui\extensions\fractal-gamemode.js"
    $expectedVer = ""
    $srcJsText = [System.IO.File]::ReadAllText($extSource)
    $mExpected = [regex]::Match($srcJsText, 'SUITE_VERSION\s*=\s*"([^"]+)"')
    if ($mExpected.Success) { $expectedVer = $mExpected.Groups[1].Value }

    if (Test-Path $patchedExt) {
        $patchedText = [System.IO.File]::ReadAllText($patchedExt)
        $mPatched = [regex]::Match($patchedText, 'SUITE_VERSION\s*=\s*"([^"]+)"')
        $patchedVer = if ($mPatched.Success) { $mPatched.Groups[1].Value } else { "unknown" }
        Write-UpdateLog "Verified patched extension in Spotify: SUITE_VERSION=$patchedVer (expected=$expectedVer)" "Green"
    } else {
        Write-UpdateLog "WARNING: $patchedExt not found after apply! Check Spotify installation path: $spotifyDir" "Yellow"
    }

    # Register Guard autostart in HKCU Run and start the updated Guard detached
    $guardScript = Join-Path $InstallDir "cs2-optimizer\cs2-spotify-guard.ps1"
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    $runCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$guardScript`""
    try {
        Set-ItemProperty -Path $runKey -Name "SpotifyProSuiteGuard" -Value $runCmd -ErrorAction SilentlyContinue
        Write-UpdateLog "Registered SpotifyProSuiteGuard autostart."
    } catch {}

    $gRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $runCmd }
    Write-UpdateLog "Started new guard PID=$($gRes.ProcessId) RET=$($gRes.ReturnValue)"

    # Restart Spotify detached in normal window with CurrentDirectory
    $spotifyExe = Join-Path $spotifyDir "Spotify.exe"
    if (Test-Path $spotifyExe) {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]1 } -ClientOnly
        $spRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "`"$spotifyExe`""
            CurrentDirectory = $spotifyDir
            ProcessStartupInformation = $startup
        }
        Write-UpdateLog "Started Spotify PID=$($spRes.ProcessId) RET=$($spRes.ReturnValue)"
    } else {
        Write-UpdateLog "Spotify.exe not found at $spotifyExe; please launch Spotify manually." "Yellow"
    }

    Write-UpdateLog "Update completed successfully! (v$expectedVer)" "Green"
} catch {
    Write-UpdateLog "UPDATE ERROR: $_" "Red"
    Write-Host "Log saved to: $LogPath" -ForegroundColor Yellow
    if ($IsFileInvocation) {
        exit 1
    }
} finally {
    if (Test-Path $StageDir) {
        Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
