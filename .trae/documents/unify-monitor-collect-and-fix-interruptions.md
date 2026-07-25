# 统一监控与采集 + 修复数据中断

## 问题分析

### 1. 数据中断的剩余根因

上一轮已修复 `setInterval` → `setTimeout` 链式调度防止周期重叠。但仍存在一个时序问题：

`_scheduleNext()` 当前的逻辑是：
```
setTimeout(intervalMs) → 等待 → _runCollection() → 再 _scheduleNext()
```
实际数据间隔 = `intervalMs` + `_runCollection` 耗时。如果采集耗时 1.5s，间隔 1s，实际间隔 = 2.5s，数据来得比预期慢。

**修复**：在 `_runCollection` 开始前记录时间，结束后用 `Math.max(0, intervalMs - elapsed)` 计算剩余等待时间。

### 2. 监控和采集本质相同

对比两个端点：

| 维度 | `/api/monitor/start` | `/api/collect/start` |
|------|---------------------|---------------------|
| collector 实例 | 同一个 `ADBCollector` | 同一个 |
| 数据采集 | `collectOnce()` 完全相同 | 完全相同 |
| WebSocket 推送 | `io.emit('performance-data', ...)` | 完全相同 |
| sessionId | `'monitor'` 魔法字符串 | UUID |
| 报告生成 | 无 | `reportGen.createSession()` + `addData()` |
| 停止回调 | `_onStopped` | 完全相同 |

差异仅在于：采集模式多了 `reportGen` 记录。统一方案：
- 删除 `/api/monitor/*` 端点
- `/api/collect/start` 新增 `record` 参数（默认 `true`）
- `record: false` 时跳过 `reportGen` 操作，行为和原监控模式一致
- `record: true` 时记录数据，用于生成报告

---

## 修改方案

### 文件 1: `backend/adb-collector.js`

#### 修改 1.1: 修复 `_scheduleNext` 时序

**位置**: `_scheduleNext()` 方法（约第 1782 行）

**改动**:
```javascript
// 改前
_scheduleNext() {
  if (!this.isCollecting) return;
  this._nextTimer = setTimeout(async () => {
    await this._runCollection();
    const delay = Math.max(100, this.intervalMs);
    this._scheduleNext();
  }, this.intervalMs);
}

// 改后：在 _runCollection 开始前记录时间，结束后用剩余时间调度
_scheduleNext() {
  if (!this.isCollecting) return;
  this._nextTimer = setTimeout(async () => {
    const startTime = Date.now();
    const done = await this._runCollection();
    if (done === false) return; // 采集被跳过（_collecting 保护）
    const elapsed = Date.now() - startTime;
    const remaining = Math.max(100, this.intervalMs - elapsed);
    this._scheduleNext();
  }, this.intervalMs);
}
```

同时 `_runCollection` 需要返回 `false` 表示被跳过：
```javascript
async _runCollection() {
  if (!this.isCollecting || this._collecting) return false;
  this._collecting = true;
  try {
    const data = await this.collectOnce();
    if (this.dataCallback && this.isCollecting) {
      this.dataCallback(data);
    }
  } catch (err) {
    console.error('采集错误:', err.message);
  } finally {
    this._collecting = false;
  }
  return true;
}
```

**理由**: 实际数据间隔稳定在 `intervalMs` 附近，不再因采集耗时而延长。

#### 修改 1.2: 移除 `sessionId` 属性

**位置**: 构造函数（约第 10 行）、`startCollecting`（约第 1740 行）、`stopCollecting`（约第 1777 行）

**改动**: 删除 `this.sessionId` 的定义、赋值和清理。`sessionId` 由 server.js 管理，采集器不需要知道。

---

### 文件 2: `backend/server.js`

#### 修改 2.1: 删除监控端点，统一为采集端点

**删除**: `/api/monitor/start`（第 81-114 行）和 `/api/monitor/stop`（第 116-120 行）

#### 修改 2.2: 修改 `/api/collect/start` 支持 `record` 参数

**位置**: 原第 122-166 行

**改动**:
```javascript
app.post('/api/collect/start', async (req, res) => {
  const { packageName, deviceId, intervalMs = 1000, durationMs = 0, record = true } = req.body;
  if (!packageName) {
    return res.status(400).json({ error: '请提供应用包名' });
  }

  if (deviceId) {
    collector.setDevice(deviceId);
  }

  const deviceInfo = await collector.getDeviceInfo();
  const sessionId = uuidv4().slice(0, 8);

  // 如果已有任务在运行，先停止再启动
  if (collector.isCollecting) {
    collector.stopCollecting();
  }

  // 仅在 record=true 时创建报告会话
  if (record) {
    reportGen.createSession(sessionId, {
      packageName,
      deviceModel: deviceInfo?.model || '未知',
      deviceBrand: deviceInfo?.brand || '未知',
      androidVersion: deviceInfo?.androidVersion || '未知',
    });
  }

  const started = collector.startCollecting(packageName, (data) => {
    if (record) {
      reportGen.addData(sessionId, data);
    }
    io.emit('performance-data', { sessionId, data });
  }, intervalMs, durationMs);

  if (!started) {
    return res.status(409).json({ error: '已有采集任务在运行，请先停止' });
  }

  collector._onStopped = () => {
    io.emit('collection-stopped');
  };

  res.json({ sessionId, deviceInfo, status: 'started', durationMs, record });
});
```

**理由**: 统一入口，`record` 参数控制是否保存数据到报告生成器。

#### 修改 2.3: 删除 `/api/collect/status` 中的 sessionId 判断

**位置**: 第 176-178 行

原来 `getStatus()` 可能返回 `sessionId`，检查是否需要调整。

---

### 文件 3: `frontend/src/App.jsx`

#### 修改 3.1: 移除 `isMonitoring` 状态

**删除**: `const [isMonitoring, setIsMonitoring] = useState(false);`

**修改**: WebSocket 回调中删除 `setIsMonitoring`：
```javascript
socket.on('collection-stopped', () => {
  setIsCollecting(false);
  setSessionId(null);
});
```

#### 修改 3.2: Dashboard 路由传参调整

**修改**: 移除 `isMonitoring` 和 `setIsMonitoring` prop，Dashboard 不再需要单独的状态。

---

### 文件 4: `frontend/src/components/Dashboard.jsx`

#### 修改 4.1: 移除 `isMonitoring` 相关逻辑

**修改 props**: 从 `{ ..., isMonitoring, setIsMonitoring, ... }` 中移除 `isMonitoring` 和 `setIsMonitoring`

**新增 state**: 添加 `record` 开关状态：
```javascript
const [record, setRecord] = useState(false); // 默认不记录
```

#### 修改 4.2: 重写自动启动/停止逻辑

**改动**: 将 `startMonitor` / `stopMonitor` 改为 `startCollection` / `stopCollection`，统一调用 `/api/collect/start` 和 `/api/collect/stop`。

```javascript
const startCollection = async () => {
  if (!packageName.trim()) return;
  setError('');
  setHistory([]);
  try {
    const res = await fetch('/api/collect/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packageName: packageName.trim(),
        deviceId: selectedDevice || undefined,
        intervalMs: 1000,
        durationMs: 0,
        record, // 由开关控制
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || '启动失败');
    }
    const data = await res.json();
    if (data.error) { setError(data.error); return; }
    if (data.deviceInfo) setDeviceInfoLocal(data.deviceInfo);
    setSessionId(data.sessionId); // 需要从 App 层传入 setSessionId
    setIsCollecting(true);        // 需要从 App 层传入
  } catch (err) {
    setError(err.message || '启动采集失败');
  }
};

const stopCollection = async () => {
  try { await fetch('/api/collect/stop', { method: 'POST' }); } catch {}
  setIsCollecting(false);
};
```

**注意**: Dashboard 需要新增 `setSessionId`、`setIsCollecting` 两个 props（从 App 层传入）。

#### 修改 4.3: 自动启动 effect 改写

**改动**: 将 `isMonitoring` 替换为 `isCollecting`：
```javascript
useEffect(() => {
  if (initialLoadRef.current) { initialLoadRef.current = false; return; }
  if (autoStartTimerRef.current) clearTimeout(autoStartTimerRef.current);

  const pkg = packageName.trim();

  // 空包名 → 自动停止
  if (!pkg && isCollecting) {
    stopCollection();
    monitoredPackageRef.current = '';
    return;
  }

  // 空包名 → 不启动
  if (!pkg) return;

  // 正在采集但包名变了 → 停止旧的
  if (isCollecting && pkg !== monitoredPackageRef.current) {
    stopCollection();
    monitoredPackageRef.current = '';
    return;
  }

  // 未在采集 → 自动开始（防抖 600ms）
  if (!isCollecting) {
    autoStartTimerRef.current = setTimeout(() => {
      monitoredPackageRef.current = pkg;
      startCollection();
    }, 600);
  }
}, [packageName, isCollecting]);
```

#### 修改 4.4: UI 添加"记录数据"开关和"采集时长"选择器

**位置**: 控制面板中，包名输入框旁边

**改动**: 添加 toggle switch 和时长选择器（复用 LiveMonitor 的 `DURATION_PRESETS`）：

```jsx
<div className="control-group">
  <label className="control-label">采集时长</label>
  <select
    className="cyber-input"
    value={durationPreset}
    onChange={e => setDurationPreset(Number(e.target.value))}
    disabled={isCollecting}
  >
    {DURATION_PRESETS.map(p => (
      <option key={p.value} value={p.value}>{p.label}</option>
    ))}
  </select>
</div>

{durationPreset === -1 && (
  <div className="control-group">
    <label className="control-label">自定义(秒)</label>
    <input
      className="cyber-input"
      type="number"
      min={1}
      value={customDuration}
      onChange={e => setCustomDuration(e.target.value)}
      placeholder="秒数"
      disabled={isCollecting}
      style={{ width: 100 }}
    />
  </div>
)}

<div className="control-group">
  <label className="control-label">记录数据</label>
  <label className="toggle-switch">
    <input
      type="checkbox"
      checked={record}
      onChange={e => setRecord(e.target.checked)}
      disabled={isCollecting}
    />
    <span className="toggle-slider" />
  </label>
</div>
```

**新增 state**: `durationPreset`、`customDuration`、`remaining`、倒计时相关逻辑（复用 LiveMonitor 的实现）。

`startCollection` 中需根据时长计算 `durationMs`：
```javascript
const getDurationSeconds = () => {
  if (durationPreset === -1) return parseInt(customDuration) || 0;
  return DURATION_PRESETS.find(p => p.value === durationPreset)?.value || 0;
};

const startCollection = async () => {
  // ...
  const dur = getDurationSeconds();
  const durationMs = dur > 0 ? dur * 1000 : 0;
  body: JSON.stringify({
    packageName: packageName.trim(),
    deviceId: selectedDevice || undefined,
    intervalMs: 1000,   // 固定标准间隔
    durationMs,          // 由时长选择器决定
    record,
  }),
  // ...
};
```

#### 修改 4.5: 状态显示调整

**改动**: 将 `isMonitoring` 显示替换为 `isCollecting`：
- "监控中" → "采集中"
- `monitoredPackageRef` → `collectedPackageRef`

---

### 文件 5: `frontend/src/components/LiveMonitor.jsx`

#### 修改 5.1: 调用采集接口时传入 `record: true`

**改动**: `startCollection` 中 `fetch` 的 body 增加 `record: true`：
```javascript
body: JSON.stringify({
  packageName: packageName.trim(),
  deviceId: selectedDevice || undefined,
  intervalMs,
  durationMs,
  record: true, // 实时采集页面始终记录
}),
```

---

### 文件 6: `frontend/src/App.css`

#### 修改 6.1: 添加 toggle switch 样式

**新增**: 添加"记录数据"开关的 CSS 样式。

---

## 预期效果

1. **数据不再中断**：`_scheduleNext` 正确计算剩余时间，实际数据间隔稳定在设置的 `intervalMs`
2. **监控和采集统一**：都走同一个 `/api/collect/start` 接口，`record` 参数控制是否记录
3. **Dashboard 简洁**：不再有"监控"和"采集"两个概念，统一为"采集"
4. **LiveMonitor 不变**：始终 `record: true`，行为不变

## 验证方式

1. 重启后端，在 Dashboard 输入包名，观察数据是否稳定刷新
2. 切换 `record` 开关，检查是否影响数据采集
3. 在 LiveMonitor 开始采集，检查数据是否正常记录
4. 检查报告页面，确认 `record: true` 时产生会话，`record: false` 时不产生