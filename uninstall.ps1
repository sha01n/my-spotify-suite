# =============================================================================
# 1-Click Rollback / Restore Script (Uninstall)
# Restores Spotify to 100% factory state and stops the CS2 background guard.
# =============================================================================

$ErrorActionPreference = "Continue"

Write-Host "==========================================================" -ForegroundColor Yellow
Write-Host " Rolling back Spotify to original factory state           " -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Yellow

# 1. Stop CS2 background guard & remove autostart
Write-Host "[1/3] Stopping CS2 background optimizer..." -ForegroundColor Cyan
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "SpotifyProSuiteGuard" -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like "*cs2-spotify-guard.ps1*" } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "      Stopped CS2 Guard process (PID: $($_.ProcessId))" -ForegroundColor Green
    }

# Restore Normal priority to all Spotify processes
Get-Process -Name "Spotify" -ErrorAction SilentlyContinue | ForEach-Object {
    try { $_.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal } catch {}
}

# 2. Restore vanilla Spotify via Spicetify
Write-Host "[2/3] Restoring original Spotify files..." -ForegroundColor Cyan
$env:Path += ";$env:LOCALAPPDATA\spicetify;$env:APPDATA\spicetify"
$spicetifyCmd = Get-Command spicetify -ErrorAction SilentlyContinue

if ($spicetifyCmd) {
    & spicetify config extensions fractal-gamemode.js- 2>$null
    & spicetify restore
    Write-Host "      Original Spotify client restored!" -ForegroundColor Green
} else {
    Write-Host "      Spicetify not found; Spotify files are already untouched." -ForegroundColor Green
}

# 3. Restart clean Spotify
Write-Host "[3/3] Restarting clean Spotify..." -ForegroundColor Cyan
$spotifyExe = "$env:APPDATA\Spotify\Spotify.exe"
if (Test-Path $spotifyExe) {
    Start-Process $spotifyExe
}

Write-Host ""
Write-Host "[OK] Rollback complete! Spotify is back to its original state." -ForegroundColor Green
