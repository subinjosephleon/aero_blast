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

echo Starting VEXA Sky Viper Flight Deck Server on http://127.0.0.1:8080 ...
start "" http://127.0.0.1:8080
"%PY_EXE%" server.py
