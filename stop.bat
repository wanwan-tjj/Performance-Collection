@echo off
title GameScope - Stopping...

echo Stopping all services...
echo.

:: ============================================
:: 1. Close related cmd windows (backend / frontend / launcher)
::    /T also kills the child python/node processes
:: ============================================
taskkill /F /T /FI "WINDOWTITLE eq GameScope-Backend*" >nul 2>&1
taskkill /F /T /FI "WINDOWTITLE eq GameScope-Frontend*" >nul 2>&1
taskkill /F /T /FI "WINDOWTITLE eq GameScope - Starting*" >nul 2>&1
taskkill /F /T /FI "WINDOWTITLE eq *backend_start.bat*" >nul 2>&1
taskkill /F /T /FI "WINDOWTITLE eq *frontend_start.bat*" >nul 2>&1

:: ============================================
:: 2. Kill services by port (double insurance)
:: ============================================
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /F /T /PID %%a >nul 2>&1
)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /F /T /PID %%a >nul 2>&1
)

echo.
echo All services stopped, windows closed.
timeout /t 1 /nobreak >nul
exit
