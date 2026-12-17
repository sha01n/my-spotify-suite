$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SpicetifyExe = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
$SpotifyApps = Join-Path $env:APPDATA "Spotify\Apps"
$SpicetifyBackup = Join-Path $env:APPDATA "spicetify\Backup"
$ExtSource = Join-Path $ScriptDir "extensions\fractal-gamemode.js"
$ExtDest = Join-Path $env:APPDATA "spicetify\Extensions\fractal-gamemode.js"

Write-Output "[1/4] Stopping Spotify..."
Get-Process -Name "Spotify" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800

Write-Output "[2/4] Upgrading Spicetify CLI..."
try {
    & $SpicetifyExe upgrade
} catch {
    Write-Output "Upgrade check warning: $_"
}

Write-Output "[3/4] Syncing extension and cleaning stale unpacked Apps..."
Copy-Item -Path $ExtSource -Destination $ExtDest -Force

$xpuiSpa = Join-Path $SpotifyApps "xpui.spa"
if (Test-Path $xpuiSpa) {
    if (Test-Path (Join-Path $SpotifyApps "xpui")) {
        Remove-Item -Path (Join-Path $SpotifyApps "xpui") -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path (Join-Path $SpotifyApps "login")) {
        Remove-Item -Path (Join-Path $SpotifyApps "login") -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $SpicetifyBackup) {
        Remove-Item -Path (Join-Path $SpicetifyBackup "*") -Force -ErrorAction SilentlyContinue
    }
}

$prefsPath = Join-Path $env:APPDATA "Spotify\prefs"
if (Test-Path $prefsPath) {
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
}

Write-Output "[4/4] Re-backing up and applying Spicetify..."
& $SpicetifyExe config extensions fractal-gamemode.js
& $SpicetifyExe backup apply

Write-Output "[OK] Spicetify and Spotify restored!"
