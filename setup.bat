@echo off
chcp 65001 >nul
title GameScope Setup Script

echo.
echo ============================================
echo   GameScope - Performance Collection System
echo   One-Click Setup Script
echo ============================================
echo.

set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "FRONTEND=%ROOT%frontend"

:: ============================================
:: 1. Check Python
:: ============================================
echo [1/6] Checking Python...
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo   [WARN] Python not found
    echo   Installing Python via winget...
    winget install Python.Python.3.12 --accept-package-agreements --accept-source-agreements
    if %errorlevel% neq 0 (
        echo   [ERROR] Auto-install failed, please install manually:
        echo   https://www.python.org/downloads/
        pause
        exit /b 1
    )
    echo   [DONE] Python installed, please re-run this script
    pause
    exit /b 0
)

for /f "tokens=*" %%i in ('python --version 2^>^&1') do set PY_VER=%%i
echo   [OK] %PY_VER%

:: ============================================
:: 2. Check Node.js (for frontend)
:: ============================================
echo.
echo [2/6] Checking Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo   [WARN] Node.js not found
    echo   Installing Node.js LTS via winget...
    winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
    if %errorlevel% neq 0 (
        echo   [ERROR] Auto-install failed, please install manually:
        echo   https://nodejs.org/
        pause
        exit /b 1
    )
    echo   [DONE] Node.js installed, please re-run this script
    pause
    exit /b 0
)

for /f "tokens=*" %%i in ('node -v') do set NODE_VER=%%i
echo   [OK] Node.js %NODE_VER%

:: ============================================
:: 3. Check ADB (Android)
:: ============================================
echo.
echo [3/6] Checking ADB...
where adb >nul 2>&1
if %errorlevel% neq 0 (
    echo   [WARN] ADB not found
    echo   Downloading Android Platform Tools...

    set "PLATFORM_TOOLS=%ROOT%platform-tools"
    set "ZIP=%ROOT%platform-tools.zip"

    if exist "%PLATFORM_TOOLS%" (
        echo   [SKIP] platform-tools already exists
    ) else (
        echo   Downloading platform-tools...
        powershell -Command "Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile '%ZIP%'" -ErrorAction Stop
        if %errorlevel% neq 0 (
            echo   [ERROR] Download failed, check network
            echo   Manual download: https://developer.android.com/studio/releases/platform-tools
            pause
            exit /b 1
        )
        echo   Extracting...
        powershell -Command "Expand-Archive -Path '%ZIP%' -DestinationPath '%ROOT%' -Force"
        del "%ZIP%" 2>nul
        echo   [DONE] platform-tools extracted
    )

    echo   [TIP] Add to PATH: %PLATFORM_TOOLS%
    echo   Or add to system PATH and re-run this script
    echo.
) else (
    for /f "tokens=*" %%i in ('adb version 2^>^&1 ^| findstr "Android"') do set ADB_VER=%%i
    echo   [OK] ADB: %ADB_VER%
)

:: ============================================
:: 4. Check iTunes (iOS USB driver)
:: ============================================
echo.
echo [4/6] Checking iTunes (iOS USB driver)...
if exist "C:\Program Files\Common Files\Apple\Mobile Device Support\AppleMobileDeviceService.exe" (
    echo   [OK] Apple Mobile Device Support found
) else if exist "C:\Program Files (x86)\Common Files\Apple\Mobile Device Support\AppleMobileDeviceService.exe" (
    echo   [OK] Apple Mobile Device Support found
) else (
    echo   [WARN] iTunes / Apple Mobile Device Support not found
    echo   iOS devices need iTunes for USB driver (usbmuxd service)
    echo   Auto-installing iTunes via winget...
    winget install --id Apple.iTunes --accept-package-agreements --accept-source-agreements
    if %errorlevel% neq 0 (
        echo   [ERROR] Auto-install failed, please install manually:
        echo   https://www.apple.com/itunes/
        echo   (Only needed for iOS collection, skip for Android only)
    ) else (
        echo   [OK] iTunes installed
    )
)

:: ============================================
:: 5. Install Python dependencies
:: ============================================
echo.
echo [5/6] Installing Python dependencies...
cd /d "%BACKEND%"
echo   Installing: fastapi uvicorn python-socketio openpyxl reportlab ...
echo   (tidevice for iOS support - may take a while)
pip install -r requirements.txt
if %errorlevel% neq 0 (
    echo   [WARN] Some Python dependencies may have failed
    echo   You can re-run: pip install -r requirements.txt
) else (
    echo   [OK] Python dependencies installed
)

:: ============================================
:: 5b. Check tidevice (iOS collection)
:: ============================================
echo.
echo [5b/6] Checking tidevice (iOS collection)...
python -c "import tidevice" 2>nul
if %errorlevel% neq 0 (
    echo   [INFO] tidevice not installed, installing for iOS support...
    pip install tidevice
    if %errorlevel% neq 0 (
        echo   [WARN] tidevice installation failed
        echo   iOS collection disabled. Retry: pip install tidevice
    ) else (
        echo   [OK] tidevice installed
    )
) else (
    echo   [OK] tidevice ready
)

:: ============================================
:: 6. Install frontend dependencies
:: ============================================
echo.
echo [6/6] Installing frontend dependencies...
cd /d "%FRONTEND%"
if exist "node_modules" (
    echo   [SKIP] Frontend dependencies already installed
) else (
    echo   Installing...
    call npm install
    if %errorlevel% neq 0 (
        echo   [ERROR] Frontend dependency installation failed
        pause
        exit /b 1
    )
    echo   [OK] Frontend dependencies installed
)

:: ============================================
:: Done
:: ============================================
echo.
echo ============================================
echo   Setup Complete!
echo ============================================
echo.
echo   Start backend : backend_start.bat
echo   Start frontend: frontend_start.bat
echo   Or double-click: start.bat (both)
echo.
echo   Browser: http://localhost:5173
echo.
echo   [iOS] iTunes (USB driver) and tidevice already handled above
echo ============================================
echo.

cd /d "%ROOT%"
pause