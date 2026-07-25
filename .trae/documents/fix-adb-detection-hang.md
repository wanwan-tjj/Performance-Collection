# 修复 ADB 检测模块无法检测到 ADB 的问题

## 诊断总结

经过对 ADB 相关代码的逐行审查，发现 **核心问题** 和 **3 个连带问题**：

### 根因：`checkADB()` 缺少超时保护

**文件**: `backend/adb-collector.js` 第 37-44 行

```javascript
async checkADB() {
    try {
      const { stdout } = await execAsync('adb version');  // ❌ 无超时！
      return { available: true, version: stdout.split('\n')[0].trim() };
    } catch {
      return { available: false, error: 'ADB未安装或未添加到PATH' };
    }
  }
```

**问题分析**:
- `execAsync` 来自 `promisify(exec)`，默认**不设置超时**，会一直等到子进程结束
- 当 ADB 服务器进程处于僵尸状态/端口冲突/多实例竞争时，`adb version` 命令会无限期挂起（等待 ADB daemon 响应）
- 一旦 `checkADB()` 挂起，后端 `/api/adb/status` 端点也挂起，前端 `fetch` 请求永远拿不到响应
- 前端 `App.jsx` 中 `checkADB()` 的 `checking` 状态初始为 `true`，侧边栏会一直显示 "检测中..."，用户无法感知是 ADB 进程卡住了

**对比项目中其他命令**（都有超时）:
- `listDevices()`: `execAsync('adb devices', { timeout: 5000 })` ✓
- `_adbShell()`: `execAsync(..., { timeout: 5000 })` ✓  
- `_execAdb()`: `execAsync(..., { timeout: timeoutMs })` ✓
- **`checkADB()`**: `execAsync('adb version')` ✗ **缺少超时**

### 连带问题 1：`connectWireless()` 缺少超时

**文件**: `backend/adb-collector.js` 第 70 行

```javascript
const { stdout } = await execAsync(`adb connect ${ip}:${port}`);  // ❌ 无超时
```

如果 ADB 服务器状态异常，无线连接操作也会挂起。

### 连带问题 2：`disconnectWireless()` 缺少超时

**文件**: `backend/adb-collector.js` 第 85 行

```javascript
const { stdout } = await execAsync(`adb disconnect ${ip}:${port}`);  // ❌ 无超时
```

同上，断开操作也会挂起。

### 连带问题 3：缺少 ADB 服务器恢复机制

项目没有提供任何 ADB 服务器管理能力（kill-server / start-server）。当 ADB 服务器进入异常状态：
- 用户只能手动打开终端执行 `adb kill-server && adb start-server`
- 前端无法提供任何恢复操作
- 即使用户重启 Node.js 后端，ADB 服务器状态也不会改变

---

## 解决方案

### 方案 A：添加超时（最小改动，必须做）

为 `checkADB()`、`connectWireless()`、`disconnectWireless()` 添加超时保护。

**改动文件**: `backend/adb-collector.js`

#### 1. `checkADB()` 添加超时 + 改进错误诊断

```javascript
async checkADB() {
    try {
      const { stdout } = await execAsync('adb version', { timeout: 8000 });
      return { available: true, version: stdout.split('\n')[0].trim() };
    } catch (err) {
      let error = 'ADB未安装或未添加到PATH';
      if (err.killed) {
        error = 'ADB 服务响应超时（8秒），请检查 ADB 进程是否正常';
      } else if (err.code === 'ENOENT') {
        error = 'ADB未安装或未添加到PATH';
      } else {
        error = `ADB 检测失败: ${err.message}`;
      }
      return { available: false, error };
    }
  }
```

#### 2. `connectWireless()` 添加超时

```javascript
async connectWireless(ip, port = 5555) {
    try {
      const { stdout } = await execAsync(`adb connect ${ip}:${port}`, { timeout: 10000 });
      // ... 其余不变
    } catch (err) {
      return { success: false, message: err.killed ? 'ADB 连接超时（10秒）' : err.message };
    }
  }
```

#### 3. `disconnectWireless()` 添加超时

```javascript
async disconnectWireless(ip, port = 5555) {
    try {
      const { stdout } = await execAsync(`adb disconnect ${ip}:${port}`, { timeout: 10000 });
      // ... 其余不变
    } catch (err) {
      return { success: false, message: err.killed ? 'ADB 断开超时（10秒）' : err.message };
    }
  }
```

---

### 方案 B：添加 ADB 服务器恢复能力（推荐附带）

当 ADB 检测超时或失败时，提供自动/手动恢复机制。

**新增 API 端点** (`backend/server.js`):

```javascript
// 重启 ADB 服务器（kill-server + start-server）
app.post('/api/adb/restart-server', async (req, res) => {
  try {
    const result = await collector.restartADBServer();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
```

**新增方法** (`backend/adb-collector.js`):

```javascript
async restartADBServer() {
    try {
      await execAsync('adb kill-server', { timeout: 5000 });
      await new Promise(r => setTimeout(r, 1000));
      const { stdout } = await execAsync('adb start-server', { timeout: 10000 });
      return { success: true, message: 'ADB 服务器已重启', detail: stdout.trim() };
    } catch (err) {
      return { success: false, message: 'ADB 服务器重启失败', detail: err.message };
    }
  }
```

**前端改动** (`DeviceManager.jsx`):

在 ADB 状态栏添加"重启 ADB"按钮，当 ADB 检测失败时显示：

```jsx
{!adbStatus.checking && !adbStatus.available && (
  <button className="cyber-button small danger" onClick={handleRestartADB}>
    <RefreshCw size={12} /> 重启 ADB
  </button>
)}
```

---

## 影响范围

| 文件 | 改动 | 说明 |
|------|------|------|
| `backend/adb-collector.js` | 修改 3 处 + 新增 1 个方法 | 添加超时 + 新增 `restartADBServer()` |
| `backend/server.js` | 新增 1 个 API 端点 | `/api/adb/restart-server` |
| `frontend/src/components/DeviceManager.jsx` | 新增 1 个按钮 + 处理函数 | "重启 ADB" 按钮 |
| 其他文件 | 无变更 | 不影响采集、监控、报告等核心功能 |

---

## 验证步骤

1. **正常场景**: 启动项目 → 侧边栏显示 "ADB 已连接"（绿灯）
2. **ADB 未安装**: 启动项目 → 侧边栏显示 "ADB 未连接"（红灯），8 秒内返回结果
3. **ADB 僵尸进程**: 手动制造 ADB 僵尸进程 → 启动项目 → 8 秒后显示超时错误 → 点击"重启 ADB" → 恢复正常
4. **无线连接**: 在 ADB 正常时，无线连接功能不受影响
5. **核心功能**: 采集、监控、报告生成不受影响

---

## 不做的改动

- 不修改 ADB 采集核心逻辑（`_collectFPS`、`_collectCPU` 等已有超时保护）
- 不修改前端 Dashboard、LiveMonitor、DataCharts、ReportGenerator
- 不修改 `setup.bat`、`start.bat`
- 不引入新的 npm 依赖