@echo off
title GameScope - Stopping...

echo Stopping all services...
taskkill /FI "WINDOWTITLE eq GameScope-Backend*" /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq GameScope-Frontend*" /F >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do taskkill /PID %%a /F >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do taskkill /PID %%a /F >nul 2>&1
adb kill-server >nul 2>&1
echo Done.

:: 检查后端启动日志
if exist "%~dp0backend\logs\server.log" (
    echo.
    echo Backend startup log (last 5 lines):
    for /f "usebackq tokens=*" %%i in (`powershell -Command "Get-Content '%~dp0backend\logs\server.log' -Tail 5"`) do echo   %%i
)

timeout /t 2 /nobreak >nul