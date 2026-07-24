@echo off
cd /d "%~dp0backend"
echo ============================================
echo   GameScope - Backend Server
echo   Port: 3001
echo ============================================
echo.
echo Starting backend...
node server.js
echo.
echo Backend stopped. Press any key to close...
pause >nul