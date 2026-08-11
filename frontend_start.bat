@echo off
cd /d "%~dp0frontend"
echo ============================================
echo   GameScope - Frontend Dev Server
echo   Port: 5173
echo ============================================
echo.

:: Check Node.js
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js not found, please run setup.bat first
    goto :end
)

:: Check package.json
if not exist "package.json" (
    echo [ERROR] package.json not found
    goto :end
)

:: Install deps if needed
if not exist "node_modules" (
    echo Installing frontend dependencies...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] Frontend dependency installation failed
        goto :end
    )
    echo [OK] Frontend dependencies installed
)

:: Check port 5173
echo.
echo Checking port 5173...
netstat -an | find ":5173" | find "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [WARN] Port 5173 is already in use, cleaning up...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do (
        taskkill /PID %%a /F >nul 2>&1
    )
    timeout /t 1 /nobreak >nul
    echo [OK] Port 5173 cleared
)

echo.
echo Starting frontend...
npm run dev

:end
echo.
echo Frontend stopped. Press any key to close...
pause >nul