$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$GuardScript = Join-Path $ScriptDir "cs2-optimizer\cs2-spotify-guard.ps1"
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*cs2-spotify-guard.ps1*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$GuardScript`""
$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
Write-Output ("Spawned Guard ReturnValue=" + $res.ReturnValue + " ProcessId=" + $res.ProcessId)
Start-Sleep -Seconds 2
