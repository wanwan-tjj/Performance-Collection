# 修复后端启动失败问题 & 项目潜在问题排查

## 概述

后端无法启动，经排查发现 5 个问题（1 严重 + 2 高 + 2 中），涉及依赖缺失、错误处理缺失、启动脚本可见性不足等。

---

## 当前状态分析

### 问题 1（严重）：`backend\node_modules` 目录缺失

**根因**：`backend\` 目录下没有 `node_modules` 文件夹，后端依赖（express、socket.io、exceljs、pdfkit 等）未安装。

**现状**：`start.bat` 第 33-47 行会检测缺失并执行 `npm install`，但 `npm install` 可能因网络问题失败，而用户看不到错误（因为还没有窗口）。

**验证**：`LS backend/` 返回的文件列表中没有 `node_modules` 目录。

### 问题 2（高）：`server.listen()` 无错误处理

**文件**：`backend\server.js` 第 234 行

```js
server.listen(PORT, () => { ... });
```

**根因**：没有 `.on('error', ...)` 处理。如果端口 3001 被占用（上次未正常关闭），进程会抛出 `EADDRINUSE` 错误并直接崩溃。

### 问题 3（高）：后端启动窗口不可见错误

**文件**：`start.bat` 第 75 行

```batch
start "GameScope-Backend" /MIN cmd /c "cd /d \"%ROOT%backend\" && node server.js"
```

**根因**：`/MIN` 最小化窗口 + `cmd /c` 进程退出即关闭窗口。如果后端因任何原因崩溃，错误信息完全不可见。

### 问题 4（中）：启动前未检查端口占用

**文件**：`start.bat`

**根因**：`start.bat` 没有在启动后端前检查端口 3001 是否已被占用。如果上次未正常关闭，端口仍被占用，新后端启动必然失败。

### 问题 5（中）：无启动错误日志

**根因**：`server.js` 没有将启动错误写入日志文件，排查问题只能靠窗口输出（而窗口不可见）。

---

## 修改方案

### 修改 1：`backend\server.js` — 添加 `server.listen()` 错误处理 + 启动日志

**内容**：在 `server.listen()` 调用处添加 error 事件监听，处理 `EADDRINUSE`（端口占用）、`EACCES`（权限不足）等常见错误，并将错误写入日志文件。

**修改位置**：第 233-240 行，替换为：

```js
const PORT = process.env.PORT || 3001;

// 启动错误日志
const fs = require('fs');
const path = require('path');
const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const startupLog = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(LOG_DIR, 'server.log'), line + '\n'); } catch {}
};

startupLog('后端服务启动中...');

server.listen(PORT, () => {
  startupLog(`服务已启动，端口: ${PORT}`);
  startupLog(`HTTP: http://localhost:${PORT}`);
  startupLog(`WebSocket: ws://localhost:${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    startupLog(`[FATAL] 端口 ${PORT} 已被占用，请先关闭占用该端口的进程`);
    startupLog(`[FATAL] 可运行 stop.bat 清理残留进程`);
  } else if (err.code === 'EACCES') {
    startupLog(`[FATAL] 无权监听端口 ${PORT}，请以管理员权限运行`);
  } else {
    startupLog(`[FATAL] 服务启动失败: ${err.message}`);
  }
  process.exit(1);
});
```

**注意**：`fs` 和 `path` 已在文件顶部引入（`path` 已存在），需要将 `fs` 的 `require` 合并到顶部。

### 修改 2：`start.bat` — 后端窗口改为可见 + 增加端口冲突检测

**内容**：
1. 启动后端前先检查端口 3001 是否被占用，若有则提示用户并自动清理
2. 将 `/MIN` 改为可见窗口（去掉 `/MIN`），让用户能看到后端日志
3. 增加 `npm install` 失败的明确提示

**修改位置**：`start.bat` 第 70-88 行，替换为：

```batch
:: ============================================
:: 0. 检查端口占用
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
:: 1. Start backend
:: ============================================
echo.
echo [1/2] Starting backend (port 3001)...
:: 使用可见窗口，方便查看后端日志；崩溃时窗口保持打开
start "GameScope-Backend" cmd /k "cd /d \"%ROOT%backend\" && node server.js"
```

**关键变化**：
- `/MIN` → 去掉（窗口可见）
- `cmd /c` → `cmd /k`（进程崩溃后窗口保持打开，可查看错误）
- 新增端口冲突检测，自动清理占用

### 修改 3：`start.bat` — 增加 `npm install` 失败诊断

**修改位置**：`start.bat` 第 33-47 行，替换为：

```batch
if not exist "%BACKEND%\node_modules" (
    echo   [INFO] Installing backend dependencies...
    echo   [INFO] 这可能需要 1-2 分钟，请耐心等待...
    cd /d "%BACKEND%"
    call npm install
    if %errorlevel% neq 0 (
        echo   [ERROR] Backend dependency installation failed
        echo   [ERROR] 请检查网络连接，或手动执行: cd backend ^& npm install
        cd /d "%ROOT%"
        pause
        exit /b 1
    )
    if not exist "%BACKEND%\node_modules" (
        echo   [ERROR] npm install 完成但 node_modules 未生成，请检查 npm 版本
        cd /d "%ROOT%"
        pause
        exit /b 1
    )
    echo   [OK] Backend dependencies installed
    cd /d "%ROOT%"
) else (
    echo   [OK] Backend dependencies ready
)
```

### 修改 4：`stop.bat` — 增加后端日志提示

**添加位置**：`stop.bat` 末尾，`exit` 之前，添加检查 `backend\logs\server.log` 的提示：

```batch
:: 检查后端启动日志
if exist "%~dp0backend\logs\server.log" (
    echo.
    echo Backend startup log (last 5 lines):
    for /f "tokens=*" %%i in ('powershell -Command "Get-Content '%~dp0backend\logs\server.log' -Tail 5"') do echo   %%i
)
```

---

## 其他潜在问题排查

### 1. `server.js` 顶部 `require` 顺序问题

`path` 在第 5 行和第 8 行被两次引入：
```js
const path = require('path');           // 第 5 行
const ReportGenerator = require('./utils/report-generator');  // 第 8 行
```

**分析**：不影响功能，但建议合并。修改 1 中需要将 `fs` 的 `require` 也放到顶部。

### 2. `backend_start.bat` 存在但未更新

`backend_start.bat` 可以独立启动后端，但没有同步错误处理改进。**建议**：保持现状，用户主要使用 `start.bat`。

### 3. `frontend\vite.config.js` 代理配置正确

前端代理 `/api` → `http://localhost:3001`，`/socket.io` → `ws://localhost:3001`，配置无误。

### 4. 字体文件存在

`backend\fonts\simhei.ttf` 文件存在，PDF 生成不会因此失败。

---

## 验证步骤

1. 运行 `stop.bat` 确保所有残留进程被清理
2. 运行 `start.bat`，观察后端窗口是否正常显示启动日志
3. 确认后端窗口显示 `服务已启动，端口: 3001`
4. 浏览器访问 `http://localhost:5173`，确认前端能正常加载
5. 在前端点击"检查 ADB 状态"，确认 API 通信正常
6. 检查 `backend\logs\server.log` 是否存在且有正常启动日志
7. 模拟端口占用场景：先启动一个后端，再启动另一个，确认错误提示正确

---

## 影响范围

| 文件 | 变更类型 | 影响 |
|------|----------|------|
| `backend\server.js` | 修改 | 添加错误处理和日志，不影响现有功能 |
| `start.bat` | 修改 | 端口检测 + 窗口可见，不影响启动流程 |
| `stop.bat` | 修改 | 新增日志提示，不影响清理功能 |
| `backend\logs\` | 新增目录 | 存放启动日志 |