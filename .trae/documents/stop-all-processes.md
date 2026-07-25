# 关闭主窗口即停止所有进程

## 目标

修改 `start.bat`，后端和前端以最小化窗口启动，主窗口作为控制面板。输入 `stop` 指令即可关闭所有服务。

## 方案

1. `start.bat` 用 `start /MIN` 启动后端和前端（最小化，不占桌面）
2. 主窗口等待用户输入指令
3. 输入 `stop` → 杀进程、关窗口、退出
4. 同时新建 `stop.bat` 作为备用（防止直接点 X 关闭主窗口后残留）

## 改动文件

| 文件 | 操作 |
|------|------|
| `start.bat` | 修改启动方式 + 末尾改为指令交互 |
| `stop.bat` | 新建 |
| 其他文件 | 无变更 |

## 实施

### Step 1: 修改 `start.bat`

**启动方式**（第 75 行和第 95 行）改为：

```batch
start "GameScope-Backend" /MIN cmd /c "cd /d \"%ROOT%backend\" && node server.js"
...
start "GameScope-Frontend" /MIN cmd /c "cd /d \"%ROOT%frontend\" && npx vite"
```

**末尾**（第 119-127 行）改为：

```batch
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

:: Kill by window title
taskkill /FI "WINDOWTITLE eq GameScope-Backend*" /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq GameScope-Frontend*" /F >nul 2>&1

:: Kill by port (double insurance)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /PID %%a /F >nul 2>&1
)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do (
    taskkill /PID %%a /F >nul 2>&1
)

echo All services stopped.
timeout /t 2 /nobreak >nul
exit
```

### Step 2: 新建 `stop.bat`（备用）

```batch
@echo off
title GameScope - Stopping...

echo Stopping all services...
taskkill /FI "WINDOWTITLE eq GameScope-Backend*" /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq GameScope-Frontend*" /F >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":3001" ^| findstr "LISTENING" 2^>nul') do taskkill /PID %%a /F >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":5173" ^| findstr "LISTENING" 2^>nul') do taskkill /PID %%a /F >nul 2>&1
adb kill-server >nul 2>&1
echo Done.
timeout /t 2 /nobreak >nul
```

## 验证

1. 双击 `start.bat` → 后端和前端最小化启动，主窗口提示输入 `stop`
2. 输入其他内容 → 提示 "Unknown command"
3. 输入 `stop` → 所有进程被杀掉，窗口关闭
4. 如果直接点 X 关闭主窗口 → 双击 `stop.bat` 清理残留