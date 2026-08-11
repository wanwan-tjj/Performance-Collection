@echo off
cd /d "%~dp0backend"
echo ============================================
echo   GameScope - Backend Server (Python)
echo   Port: 3001
echo ============================================
echo.

:: Check Python
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Python not found, please run setup.bat first
    pause
    exit /b 1
)

:: Check requirements.txt
if not exist "requirements.txt" (
    echo [ERROR] requirements.txt not found
    pause
    exit /b 1
)

:: Install deps if needed
echo Checking Python dependencies...
python -c "import fastapi" 2>nul
if %errorlevel% neq 0 (
    echo Installing Python dependencies...
    pip install -r requirements.txt
    if %errorlevel% neq 0 (
        echo [ERROR] Python dependency installation failed
        pause
        exit /b 1
    )
    echo [OK] Python dependencies installed
)

echo.
echo Starting backend server...

:: Reset ADB server to ensure clean state
where adb >nul 2>&1
if %errorlevel% equ 0 (
    echo Resetting ADB server...
    adb kill-server 2>nul
    adb start-server 2>nul
    echo [OK] ADB server ready
)

python main.py
echo.
echo Backend stopped. Press any key to close...
pause >nul