@echo off
cd /d "%~dp0frontend"
echo ============================================
echo   GameScope - Frontend Dev Server
echo   Port: 5173
echo ============================================
echo.
echo Starting frontend...
npx vite
echo.
echo Frontend stopped. Press any key to close...
pause >nul