# =============================================================================
# My Spotify Suite - Standalone 1-Click Self-Updater (Windows)
# Works BOTH for git clones and ZIP installs (no git required).
# =============================================================================
param(
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RawBase = "https://raw.githubusercontent.com/sha01n/my-spotify-suite/main"
$LogPath = Join-Path $env:TEMP "agy-spotify-update.log"

function Write-UpdateLog([string]$Msg) {
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "[$ts] $Msg"
    Write-Host $line -ForegroundColor Cyan
    try { Add-Content -Path $LogPath -Value $line -Encoding UTF8 } catch {}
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
            $dirty = & git -C $InstallDir status --porcelain 2>$null
            if ([string]::IsNullOrWhiteSpace(($dirty -join ""))) {
                Write-UpdateLog "Clean git repo detected; trying git fetch + reset..."
                & git -C $InstallDir fetch origin main 2>&1 | Out-Null
                if ($LASTEXITCODE -eq 0) {
                    & git -C $InstallDir reset --hard origin/main 2>&1 | Out-Null
                    if ($LASTEXITCODE -eq 0) {
                        $usedGit = $true
                        Write-UpdateLog "Git update succeeded."
                    }
                }
            } else {
                Write-UpdateLog "Git repo has local changes; falling back to direct HTTPS download."
            }
        } catch {
            Write-UpdateLog "Git update failed ($_); falling back to direct HTTPS download."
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
        Write-UpdateLog "Integrity checks passed (JS=$($jsInfo.Length)B, Guard=$($guardInfo.Length)B)."

        foreach ($rel in $files) {
            $src = Join-Path $StageDir ($rel -replace '/', '\')
            $dst = Join-Path $InstallDir ($rel -replace '/', '\')
            $dstParent = Split-Path -Parent $dst
            if (-not (Test-Path $dstParent)) { New-Item -ItemType Directory -Path $dstParent -Force | Out-Null }
            Copy-Item -Path $src -Destination $dst -Force
        }
        Write-UpdateLog "Copied validated files into $InstallDir."
    } else {
        # Still verify repo files after git pull
        $repoJs = Join-Path $InstallDir "extensions\fractal-gamemode.js"
        $repoGuard = Join-Path $InstallDir "cs2-optimizer\cs2-spotify-guard.ps1"
        if ((Get-Item $repoJs).Length -le 50000 -or (Get-Item $repoGuard).Length -le 10000) {
            throw "Post-git integrity check failed."
        }
    }

    # Copy extension to Spicetify Extensions folder
    $spicetifyExtDir = Join-Path $env:APPDATA "spicetify\Extensions"
    if (-not (Test-Path $spicetifyExtDir)) {
        New-Item -ItemType Directory -Path $spicetifyExtDir -Force | Out-Null
    }
    $extSource = Join-Path $InstallDir "extensions\fractal-gamemode.js"
    $extDest = Join-Path $spicetifyExtDir "fractal-gamemode.js"
    Copy-Item -Path $extSource -Destination $extDest -Force
    Write-UpdateLog "Updated Spicetify extension: $extDest"

    # Stop Spotify cleanly before patching
    Write-UpdateLog "Closing Spotify..."
    Stop-Process -Name "Spotify" -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800

    # Ensure Spicetify CLI exists and apply patch
    $spicetifyDir = Join-Path $env:LOCALAPPDATA "spicetify"
    $spicetifyExe = Join-Path $spicetifyDir "spicetify.exe"
    if (-not (Test-Path $spicetifyExe)) {
        $cmd = Get-Command spicetify -ErrorAction SilentlyContinue
        if ($cmd) { $spicetifyExe = $cmd.Source }
    }
    if (-not (Test-Path $spicetifyExe)) {
        Write-UpdateLog "Downloading Spicetify CLI..."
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

    & $spicetifyExe config extensions fractal-gamemode.js | Out-Null
    Write-UpdateLog "Running spicetify apply..."
    & $spicetifyExe apply
    if ($LASTEXITCODE -ne 0) {
        Write-UpdateLog "spicetify apply returned $LASTEXITCODE; trying restore + backup apply..."
        & $spicetifyExe restore 2>$null
        & $spicetifyExe backup apply
        if ($LASTEXITCODE -ne 0) {
            throw "spicetify backup apply failed with exit code $LASTEXITCODE"
        }
    }

    # Register Guard autostart in HKCU Run
    $guardScript = Join-Path $InstallDir "cs2-optimizer\cs2-spotify-guard.ps1"
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    $runCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$guardScript`""
    try {
        Set-ItemProperty -Path $runKey -Name "SpotifyProSuiteGuard" -Value $runCmd -ErrorAction SilentlyContinue
        Write-UpdateLog "Registered SpotifyProSuiteGuard autostart."
    } catch {}

    # Restart Guard detached (never kill self)
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessId -ne $PID -and $_.CommandLine -like "*cs2-spotify-guard.ps1*"
    } | ForEach-Object {
        Write-UpdateLog "Stopping old guard PID=$($_.ProcessId)"
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 600
    $gRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $runCmd }
    Write-UpdateLog "Started new guard PID=$($gRes.ProcessId) RET=$($gRes.ReturnValue)"

    # Restart Spotify detached in normal window with CurrentDirectory
    $spotifyExe = Join-Path $env:APPDATA "Spotify\Spotify.exe"
    if (Test-Path $spotifyExe) {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]1 } -ClientOnly
        $spRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = "`"$spotifyExe`""
            CurrentDirectory = (Join-Path $env:APPDATA "Spotify")
            ProcessStartupInformation = $startup
        }
        Write-UpdateLog "Started Spotify PID=$($spRes.ProcessId) RET=$($spRes.ReturnValue)"
    }

    Write-UpdateLog "Update completed successfully!"
} catch {
    Write-UpdateLog "UPDATE ERROR: $_"
    exit 1
} finally {
    if (Test-Path $StageDir) {
        Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
