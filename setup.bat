@echo off
chcp 65001 >nul
title GameScope 环境安装脚本

echo.
echo ╔══════════════════════════════════════════════╗
echo ║     GameScope - 手游性能采集系统              ║
echo ║     一键环境安装脚本                          ║
echo ╚══════════════════════════════════════════════╝
echo.

set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "FRONTEND=%ROOT%frontend"

:: ============================================
:: 1. 检查 Node.js
:: ============================================
echo [1/4] 检查 Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo   [警告] Node.js 未安装
    echo   正在通过 winget 安装 Node.js LTS...
    winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
    if %errorlevel% neq 0 (
        echo   [错误] 自动安装失败，请手动下载安装:
        echo   https://nodejs.org/zh-cn/download
        pause
        exit /b 1
    )
    echo   [完成] Node.js 安装成功，请重新运行此脚本
    pause
    exit /b 0
)

for /f "tokens=*" %%i in ('node -v') do set NODE_VER=%%i
echo   [确定] Node.js 已安装: %NODE_VER%

:: 检查版本
for /f "tokens=1 delims=v." %%a in ("%NODE_VER%") do set NODE_MAJOR=%%a
if %NODE_MAJOR% LSS 18 (
    echo   [警告] Node.js 版本过低 ^(需要 v18+^)，正在升级...
    winget upgrade OpenJS.NodeJS.LTS --accept-package-agreements
)

:: ============================================
:: 2. 检查 ADB
:: ============================================
echo.
echo [2/4] 检查 ADB...
where adb >nul 2>&1
if %errorlevel% neq 0 (
    echo   [警告] ADB 未找到
    echo   正在下载 Android Platform Tools...
    
    set "PLATFORM_TOOLS=%ROOT%platform-tools"
    set "ZIP=%ROOT%platform-tools.zip"
    
    if exist "%PLATFORM_TOOLS%" (
        echo   [跳过] platform-tools 目录已存在
    ) else (
        echo   正在下载 platform-tools...
        powershell -Command "Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile '%ZIP%'" -ErrorAction Stop
        if %errorlevel% neq 0 (
            echo   [错误] 下载失败，请检查网络连接
            echo   也可以手动下载: https://developer.android.com/studio/releases/platform-tools
            pause
            exit /b 1
        )
        echo   正在解压...
        powershell -Command "Expand-Archive -Path '%ZIP%' -DestinationPath '%ROOT%' -Force"
        del "%ZIP%" 2>nul
        echo   [完成] platform-tools 下载解压完成
    )
    
    echo   [提示] 请将以下路径添加到系统 PATH 环境变量:
    echo   %PLATFORM_TOOLS%
    echo.
    echo   或者每次使用时在终端中临时添加:
    echo   set PATH=%PLATFORM_TOOLS%;%%PATH%%
    echo.
) else (
    for /f "tokens=*" %%i in ('adb version 2^>^&1 ^| findstr "Android"') do set ADB_VER=%%i
    echo   [确定] ADB 已安装: %ADB_VER%
)

:: ============================================
:: 3. 安装后端依赖
:: ============================================
echo.
echo [3/4] 安装后端依赖...
cd /d "%BACKEND%"
if exist "node_modules" (
    echo   [跳过] 后端依赖已安装
) else (
    echo   正在安装...
    call npm install
    if %errorlevel% neq 0 (
        echo   [错误] 后端依赖安装失败
        pause
        exit /b 1
    )
    echo   [完成] 后端依赖安装成功
)

:: ============================================
:: 4. 安装前端依赖
:: ============================================
echo.
echo [4/4] 安装前端依赖...
cd /d "%FRONTEND%"
if exist "node_modules" (
    echo   [跳过] 前端依赖已安装
) else (
    echo   正在安装...
    call npm install
    if %errorlevel% neq 0 (
        echo   [错误] 前端依赖安装失败
        pause
        exit /b 1
    )
    echo   [完成] 前端依赖安装成功
)

:: ============================================
:: 完成
:: ============================================
echo.
echo ╔══════════════════════════════════════════════╗
echo ║     环境安装完成！                            ║
echo ╠══════════════════════════════════════════════╣
echo ║  启动后端: cd backend ^& node server.js       ║
echo ║  启动前端: cd frontend ^& npx vite            ║
echo ║  浏览器打开: http://localhost:5173           ║
echo ╚══════════════════════════════════════════════╝
echo.

cd /d "%ROOT%"
pause