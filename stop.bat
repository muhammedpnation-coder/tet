@echo off
chcp 65001 >nul
setlocal

echo Stopping QUREO AI Agent local server on port 8000...

for /f "tokens=5" %%a in ('netstat -ano ^| findstr "127.0.0.1:8000" ^| findstr "LISTENING"') do (
    echo Terminating process PID %%a...
    taskkill /F /PID %%a >nul 2>nul
)

echo QUREO AI Agent local server stopped.
endlocal
