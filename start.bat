@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   QUREO AI Agent - Starting Local Assistant
echo ==================================================

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python 3 is not installed or not in PATH.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/5] Creating lightweight Python virtual environment...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create Python virtual environment.
        pause
        exit /b 1
    )
)

call ".venv\Scripts\activate.bat"

echo [2/5] Verifying Python backend dependencies...
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, pydantic, httpx, websockets" 2>nul
if errorlevel 1 (
    echo Installing packages from requirements.txt...
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Failed to install Python dependencies.
        pause
        exit /b 1
    )
)

if not exist "dist\index.html" (
    where npm >nul 2>nul
    if errorlevel 1 (
        echo [ERROR] Node.js/npm not found and dist\index.html is missing.
        echo Install Node.js 18+ and run "npm install && npm run build" first.
        pause
        exit /b 1
    )
    echo [3/5] Building frontend dashboard...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
    call npm run build
    if errorlevel 1 (
        echo [ERROR] Frontend build failed.
        pause
        exit /b 1
    )
) else (
    echo [3/5] Frontend dist\index.html already built.
)

echo [4/5] Initializing SQLite database...
".venv\Scripts\python.exe" -c "from backend.database import init_db; init_db()"
if errorlevel 1 (
    echo [ERROR] SQLite database initialization failed.
    pause
    exit /b 1
)

echo [5/5] Starting FastAPI server on http://127.0.0.1:8000 ...
start "QUREO-AI-Backend" /B ".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --workers 1

powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } } catch { Start-Sleep -Milliseconds 500 } } exit 1"
if errorlevel 1 (
    echo [ERROR] FastAPI server did not become healthy on 127.0.0.1:8000.
    pause
    exit /b 1
)

echo Opening Google Chrome at http://127.0.0.1:8000 ...
start "" chrome "http://127.0.0.1:8000" 2>nul
if errorlevel 1 (
    start "" "http://127.0.0.1:8000"
)

echo QUREO AI Agent is running on http://127.0.0.1:8000
echo Use stop.bat to stop the local server safely.
endlocal
