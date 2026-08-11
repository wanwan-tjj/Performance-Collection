@echo off
title GameScope - Starting...

set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "FRONTEND=%ROOT%frontend"

echo.
echo ============================================
echo        GameScope - Starting Services...
echo ============================================
echo.

:: ============================================
:: Check Python
:: ============================================
echo [Check] Python...
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo   [ERROR] Python is not installed or not in PATH
    echo   Please run setup.bat first or install manually
    echo   https://www.python.org/downloads/
    pause
    exit /b 1
)
for /f "tokens=*" %%i in ('python --version 2^>^&1') do echo   [OK] %%i

:: ============================================
:: Check Node.js
:: ============================================
echo.
echo [Check] Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo   [ERROR] Node.js is not installed or not in PATH
    echo   Please run setup.bat first or install manually
    echo   https://nodejs.org/
    pause
    exit /b 1
)
for /f "tokens=*" %%i in ('node -v') do echo   [OK] Node.js %%i

:: ============================================
:: Check Python dependencies
:: ============================================
echo.
echo [Check] Python dependencies...
if not exist "%BACKEND%\requirements.txt" (
    echo   [ERROR] backend\requirements.txt not found
    pause
    exit /b 1
)
python -c "import fastapi" 2>nul
if %errorlevel% neq 0 (
    echo   [INFO] Installing Python dependencies...
    cd /d "%BACKEND%"
    pip install -r requirements.txt
    if %errorlevel% neq 0 (
        echo   [ERROR] Python dependency installation failed
        cd /d "%ROOT%"
        pause
        exit /b 1
    )
    echo   [OK] Python dependencies installed
    cd /d "%ROOT%"
) else (
    echo   [OK] Python dependencies ready
)

:: ============================================
:: Check frontend dependencies
:: ============================================
echo.
echo [Check] Frontend dependencies...
if not exist "%FRONTEND%\package.json" (
    echo   [ERROR] frontend\package.json not found
    pause
    exit /b 1
)
if not exist "%FRONTEND%\node_modules" (
    echo   [INFO] Installing frontend dependencies...
    cd /d "%FRONTEND%"
    call npm install
    if %errorlevel% neq 0 (
        echo   [ERROR] Frontend dependency installation failed
        cd /d "%ROOT%"
        pause
        exit /b 1
    )
    echo   [OK] Frontend dependencies installed
    cd /d "%ROOT%"
) else (
    echo   [OK] Frontend dependencies ready
)

:: ============================================
:: Check port 3001
:: ============================================
echo.
echo [Check] Port 3001...
netstat -an | find ":3001" | find "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo   [WARN] Port 3001 is already in use, cleaning up...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do (
        taskkill /PID %%a /F >nul 2>&1
    )
    timeout /t 1 /nobreak >nul
    echo   [OK] Port 3001 cleared
)

:: ============================================
:: 1. Start backend (Python)
:: ============================================
echo.
echo [1/2] Starting backend (Python, port 3001)...
start "GameScope-Backend" cmd /k "cd /d "%ROOT%backend" && python main.py"

:: Wait for backend
echo   Waiting for backend...
set "BACKEND_OK=0"
set "BK_WAIT=0"
:wait_bk
netstat -an | find ":3001" | find "LISTENING" >nul 2>&1
if not errorlevel 1 set "BACKEND_OK=1" & goto :bk_ready
set /a BK_WAIT+=1
timeout /t 1 /nobreak >nul
if %BK_WAIT% LSS 15 goto :wait_bk
:bk_ready
if "%BACKEND_OK%"=="1" (echo   [OK] Backend is running) else (echo   [WARN] Backend may not have started - check the backend window)

:: ============================================
:: Check port 5173
:: ============================================
echo.
echo [Check] Port 5173...
netstat -an | find ":5173" | find "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo   [WARN] Port 5173 is already in use, cleaning up...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do (
        taskkill /PID %%a /F >nul 2>&1
    )
    timeout /t 1 /nobreak >nul
    echo   [OK] Port 5173 cleared
)

:: ============================================
:: 2. Start frontend
:: ============================================
echo.
echo [2/2] Starting frontend (port 5173)...
start "GameScope-Frontend" cmd /k "cd /d "%ROOT%frontend" && npm run dev"

:: Wait for frontend
echo   Waiting for frontend...
set "FRONT_OK=0"
set "FE_WAIT=0"
:wait_fe
netstat -an | find ":5173" | find "LISTENING" >nul 2>&1
if not errorlevel 1 set "FRONT_OK=1" & goto :fe_ready
set /a FE_WAIT+=1
timeout /t 1 /nobreak >nul
if %FE_WAIT% LSS 30 goto :wait_fe
:fe_ready

if "%FRONT_OK%"=="1" (
    echo   [OK] Frontend is running
    echo.
    echo Opening browser...
    start http://localhost:5173
) else (
    echo.
    echo [!] Frontend startup timeout - please open http://localhost:5173 manually
)

echo.
echo ============================================
echo   Services started!
echo   Browser: http://localhost:5173
echo ============================================
echo.
echo   Type "stop" and press Enter to stop all services
echo.

:wait_input
set /p "CMD=^> "
if /i "%CMD%"=="stop" goto :cleanup
echo   Unknown command. Type "stop" to stop all services.
goto :wait_input

:cleanup
echo.
echo Stopping all services...

:: Kill by window title (with process trees)
taskkill /F /T /FI "WINDOWTITLE eq GameScope-Backend*" >nul 2>&1
taskkill /F /T /FI "WINDOWTITLE eq GameScope-Frontend*" >nul 2>&1

:: Kill by port (double insurance)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /F /T /PID %%a >nul 2>&1
)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /F /T /PID %%a >nul 2>&1
)

echo All services stopped.
timeout /t 2 /nobreak >nul
exit