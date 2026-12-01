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

if not exist ".venv" (
    echo [1/4] Creating lightweight Python virtual environment...
    python -m venv .venv
)

call ".venv\Scripts\activate.bat"

echo [2/4] Installing backend requirements...
python -m pip install --quiet --upgrade pip
pip install --quiet -r requirements.txt

if not exist "dist\index.html" (
    where npm >nul 2>nul
    if not errorlevel 1 (
        echo [3/4] Building dashboard UI...
        call npm install --silent
        call npm run build
    ) else (
        echo [WARN] Node.js not found and dist/ missing. API will run on http://127.0.0.1:8000
    )
)

echo [4/4] Initializing SQLite database and launching FastAPI on 127.0.0.1:8000...
python -c "from backend.database import init_db; init_db()"

start "QUREO-AI-Backend" /B ".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --workers 1

timeout /t 2 /nobreak >nul

echo Opening Google Chrome at http://127.0.0.1:8000 ...
start "" chrome "http://127.0.0.1:8000" 2>nul
if errorlevel 1 (
    start "" "http://127.0.0.1:8000"
)

echo QUREO AI Agent is running on http://127.0.0.1:8000
echo Use stop.bat to stop the local server safely.
endlocal
