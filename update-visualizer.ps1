$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SpicetifyExe = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
$ExtSource = Join-Path $ScriptDir "extensions\fractal-gamemode.js"
$ExtDest = Join-Path $env:APPDATA "spicetify\Extensions\fractal-gamemode.js"

Copy-Item -Path $ExtSource -Destination $ExtDest -Force
& $SpicetifyExe apply
Write-Host "[OK] Updated Spotify Visualizer extension with Smooth Flow & Customizer panel!" -ForegroundColor Green
