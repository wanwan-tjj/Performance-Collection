# 修复 start.bat 闪退问题 — 实施计划

## 诊断总结

经过深入排查，发现以下 **3 个根因** 导致 `start.bat` 双击闪退：

### 根因 1：文件编码问题 (UTF-8 without BOM)
- `start.bat` 以 **UTF-8 无 BOM** 格式保存
- 中文 Windows 系统默认代码页为 **936 (GBK)**
- `chcp 65001` 在第 2 行才执行，但 cmd.exe 在第 1-2 行读取时用的是默认代码页 936
- 虽然 `chcp 65001` 之后的行理论上会以 UTF-8 读取，但 cmd 行缓冲机制在某些情况下仍会出问题
- 验证：`setup.bat` 同为 UTF-8 无 BOM，但它的内容不同，碰巧没有触发解析器崩溃

### 根因 2：`start` 命令的 `^&^&` 转义不可靠
- `start "title" cmd /k cd /d "%PATH%" ^&^& node server.js`
- `start` 内部使用 `CreateProcess` API，其对 `&&` 的传递行为在不同 Windows 版本中不一致
- 路径含空格 (`Trea project`) 时，`start` 的参数解析可能错误分割命令行

### 根因 3：中文特殊字符在 `echo` 中可能产生意外字节序列
- `echo ╔══════════╗` 等 box-drawing 字符在 GBK 解释下可能产生特殊的控制字符
- 这些字符在 cmd 解析器读取时可能触发意外行为

---

## 解决方案：拆分脚本 + 纯英文 + UTF-8 BOM

采用 **3 文件策略**，彻底消除所有问题：

### 文件 1：`backend_start.bat` (新建)
- 纯英文，UTF-8 with BOM
- 负责启动后端
- 包含错误处理和 `pause` 保持窗口不关闭

### 文件 2：`frontend_start.bat` (新建)
- 纯英文，UTF-8 with BOM
- 负责启动前端
- 包含错误处理和 `pause` 保持窗口不关闭

### 文件 3：`start.bat` (重写)
- 纯英文，UTF-8 with BOM
- 检查 Node.js 和依赖
- 调用 wrapper 脚本启动服务
- 验证端口就绪后打开浏览器

---

## 具体实施步骤

### Step 1: 创建 `backend_start.bat`

```batch
@echo off
cd /d "%~dp0..\backend"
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
```

### Step 2: 创建 `frontend_start.bat`

```batch
@echo off
cd /d "%~dp0..\frontend"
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
```

### Step 3: 重写 `start.bat`

```batch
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

:: Check Node.js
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

:: Check backend dependencies
echo.
echo [Check] Backend dependencies...
if not exist "%BACKEND%\node_modules" (
    echo   [INFO] Installing backend dependencies...
    cd /d "%BACKEND%"
    call npm install
    if %errorlevel% neq 0 (
        echo   [ERROR] Backend dependency installation failed
        cd /d "%ROOT%"
        pause
        exit /b 1
    )
    echo   [OK] Backend dependencies installed
    cd /d "%ROOT%"
) else (
    echo   [OK] Backend dependencies ready
)

:: Check frontend dependencies
echo.
echo [Check] Frontend dependencies...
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

:: Start backend
echo.
echo [1/2] Starting backend (port 3001)...
start "GameScope-Backend" "%ROOT%backend_start.bat"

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

:: Start frontend
echo.
echo [2/2] Starting frontend (port 5173)...
start "GameScope-Frontend" "%ROOT%frontend_start.bat"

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
echo   Closing this window will NOT stop services
echo ============================================
echo.
echo Press any key to close this window...
pause >nul
```

### Step 4: 确保文件编码为 UTF-8 with BOM
- 使用 PowerShell 确保 3 个 `.bat` 文件都保存为 UTF-8 with BOM
- 这是 Windows cmd.exe 正确识别 UTF-8 中文内容的唯一可靠方式

---

## 验证步骤

1. 双击 `start.bat`，主窗口应显示检查信息和启动进度
2. 后端窗口应打开并显示 "Backend Server" 标题，端口 3001 监听中
3. 前端窗口应打开并显示 "Frontend Dev Server" 标题，端口 5173 监听中
4. 浏览器应自动打开 `http://localhost:5173`
5. 关闭主窗口不应影响后端和前端窗口运行

---

## 影响范围

| 文件 | 操作 | 说明 |
|------|------|------|
| `start.bat` | 重写 | 纯英文 + UTF-8 BOM + wrapper 脚本调用 |
| `backend_start.bat` | 新建 | 后端启动包装脚本 |
| `frontend_start.bat` | 新建 | 前端启动包装脚本 |
| 其他文件 | 无变更 | 后端代码、前端代码、setup.bat 均不变 |

---

## 不做的改动

- 不修改后端代码 (server.js, adb-collector.js, report-generator.js)
- 不修改前端代码
- 不修改 setup.bat
- 不修改 package.json