# =============================================================================
# Installer: Spotify Fractal Visualizer + CS2 Game Mode (Non-Interactive)
# =============================================================================

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtSource = Join-Path $ScriptDir "extensions\fractal-gamemode.js"
$GuardScript = Join-Path $ScriptDir "cs2-optimizer\cs2-spotify-guard.ps1"
$SpicetifyDir = Join-Path $env:LOCALAPPDATA "spicetify"
$SpicetifyExe = Join-Path $SpicetifyDir "spicetify.exe"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " Installing Spotify Visualizer (4 modes) + CS2 Game Mode + Auto-Update " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Check / Download official Spicetify CLI
if (-not (Test-Path $SpicetifyExe)) {
    Write-Host "[1/4] Downloading latest official Spicetify CLI from GitHub..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Path $SpicetifyDir -Force | Out-Null

    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/spicetify/cli/releases/latest" -UseBasicParsing
    $asset = $release.assets | Where-Object { $_.name -like "*windows-x64.zip" } | Select-Object -First 1
    if (-not $asset) {
        throw "Could not find windows-x64.zip in latest Spicetify release."
    }

    $zipPath = Join-Path $SpicetifyDir "spicetify.zip"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipPath -UseBasicParsing
    Expand-Archive -Path $zipPath -DestinationPath $SpicetifyDir -Force
    Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue
    Write-Host "      Spicetify $($release.tag_name) installed at $SpicetifyDir" -ForegroundColor Green
} else {
    Write-Host "[1/4] Spicetify CLI already installed ($SpicetifyExe)." -ForegroundColor Green
}

$env:Path += ";$SpicetifyDir"

# 2. Initialize Spicetify config and copy extension
Write-Host "[2/4] Preparing Spicetify config and copying extension..." -ForegroundColor Cyan
$configPath = & $SpicetifyExe -c
$configRoot = Split-Path -Parent $configPath
$extDir = Join-Path $configRoot "Extensions"

if (-not (Test-Path $extDir)) {
    New-Item -ItemType Directory -Path $extDir -Force | Out-Null
}

Copy-Item -Path $ExtSource -Destination (Join-Path $extDir "fractal-gamemode.js") -Force
Write-Host "      Extension copied: $extDir\fractal-gamemode.js" -ForegroundColor Green

# 3. Create backup (for 1-click rollback) and apply patch (handles Spotify auto-updates)
Write-Host "[3/4] Creating backup and applying patch to Spotify..." -ForegroundColor Cyan
& $SpicetifyExe config extensions fractal-gamemode.js
try {
    & $SpicetifyExe backup apply
} catch {
    Write-Host "      Spotify updated since last backup; refreshing backup and applying..." -ForegroundColor Yellow
    & $SpicetifyExe restore 2>$null
    & $SpicetifyExe backup apply
}

# 4. Start CS2 background guard & register autostart
Write-Host "[4/4] Starting CS2 background optimizer daemon..." -ForegroundColor Cyan
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like "*cs2-spotify-guard.ps1*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$guardRunCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$GuardScript`""
try {
    Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "SpotifyProSuiteGuard" -Value $guardRunCmd -ErrorAction SilentlyContinue
} catch {}
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $guardRunCmd } | Out-Null

Write-Host ""
Write-Host "[OK] Installation complete!" -ForegroundColor Green
Write-Host "     Topbar buttons added to Spotify: [Visualizer] and [CS2 Mode]" -ForegroundColor White
Write-Host "     To rollback in 1 click, run: ОТКАТИТЬ_ВСЕ.bat (or uninstall.ps1)" -ForegroundColor Yellow
