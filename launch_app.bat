@echo off
setlocal
cd /d "%~dp0"

set "PY_EXE="
if exist "C:\Users\SUBIN\AppData\Local\Python\bin\python.exe" (
    set "PY_EXE=C:\Users\SUBIN\AppData\Local\Python\bin\python.exe"
) else (
    where python >nul 2>nul && set "PY_EXE=python"
)

if "%PY_EXE%"=="" (
    echo Python executable not found. Please install Python 3.11+ or add it to PATH.
    pause
    exit /b 1
)

set "APP_BROWSER="
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    set "APP_BROWSER=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
)
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    set "APP_BROWSER=C:\Program Files\Google\Chrome\Application\chrome.exe"
)

echo Launching VEXA // Sky Viper Desktop App...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$py = '%PY_EXE%'; $browser = '%APP_BROWSER%'; $url = 'http://127.0.0.1:8080';" ^
  "$srv = Start-Process -FilePath $py -ArgumentList 'server.py' -WorkingDirectory '%CD%' -WindowStyle Hidden -PassThru;" ^
  "try {" ^
  "  for ($i = 0; $i -lt 30; $i++) {" ^
  "    try { $r = Invoke-WebRequest -Uri ($url + '/api/health') -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { break } } catch { Start-Sleep -Milliseconds 200 }" ^
  "  }" ^
  "  if ($browser) {" ^
  "    $prof = Join-Path $env:LOCALAPPDATA 'VEXA_AppProfile';" ^
  "    $app = Start-Process -FilePath $browser -ArgumentList @('--app=' + $url, '--user-data-dir=' + $prof, '--no-first-run', '--no-default-browser-check', '--window-size=1280,800') -PassThru;" ^
  "    $app.WaitForExit();" ^
  "  } else {" ^
  "    Start-Process $url;" ^
  "    Read-Host 'Press Enter to stop VEXA server';" ^
  "  }" ^
  "} finally { if ($srv -and -not $srv.HasExited) { Stop-Process -Id $srv.Id -Force } }"
