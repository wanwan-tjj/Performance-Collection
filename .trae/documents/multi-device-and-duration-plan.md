# 计划：多设备选择 + 采集时长控制

## 概述

为 LiveMonitor（实时采集页）增加两个功能：
1. 当检测到多台设备时，在采集页面显示设备选择下拉框
2. 增加采集时长设置，支持定时自动停止采集

---

## 当前状态分析

### 已有能力
- **后端** `adb-collector.js`：`setDevice(deviceId)` 方法已存在，`listDevices()` 已返回设备列表
- **后端** `server.js`：`POST /api/adb/select-device` 路由已存在，`/api/collect/start` 已可用
- **前端** `DeviceManager.jsx`：设备选择 UI 已实现，但仅在"设备管理"页面
- **前端** `LiveMonitor.jsx`：有 `loadDevices()` 函数但获取的设备列表未用于选择，`startCollection` 未传 `deviceId`

### 缺失部分
- `LiveMonitor` 没有设备下拉选择 UI
- `/api/collect/start` 未接收 `deviceId` 参数
- 没有采集时长设置和自动停止逻辑
- 没有倒计时显示

---

## 变更清单

### 1. 后端 `server.js` — `/api/collect/start` 增加 deviceId 参数

**文件**: `backend/server.js` (第 70-92 行)

**改什么**: 从请求体接收 `deviceId`，调用前先 `collector.setDevice(deviceId)`

```js
// 开始采集
app.post('/api/collect/start', async (req, res) => {
  const { packageName, deviceId, intervalMs = 1000 } = req.body;
  if (!packageName) {
    return res.status(400).json({ error: '请提供应用包名' });
  }

  // 指定设备
  if (deviceId) {
    collector.setDevice(deviceId);
  }

  const deviceInfo = await collector.getDeviceInfo();
  // ... 其余不变
```

### 2. 后端 `adb-collector.js` — 自动停止支持

**文件**: `backend/adb-collector.js`

**改什么**: 在 `startCollecting` 中增加 `durationMs` 参数，超时自动调用 `stopCollecting`

```js
startCollecting(packageName, callback, intervalMs = 1000, durationMs = 0) {
  // ... 现有逻辑

  // 定时自动停止
  if (durationMs > 0) {
    setTimeout(() => {
      this.stopCollecting();
    }, durationMs);
  }
  return true;
}
```

### 3. 前端 `LiveMonitor.jsx` — 设备选择 + 时长控制

**文件**: `frontend/src/components/LiveMonitor.jsx`

**改什么**:
- 新增 state: `duration`（采集时长秒数，0=无限）、`remaining`（剩余秒数）
- 控制面板增加一行：设备选择下拉框 + 时长选择/输入
- HUD 区域增加倒计时显示
- `startCollection` 传 `deviceId` 和 `duration` 到后端
- 自动停止后更新 UI 状态

**UI 布局变化**:
```
[游戏包名输入框]  [采集间隔]  [设备选择(多设备时显示)]  [时长选择]  [开始/停止按钮]
                                     ↓
                          设备信息栏 + 倒计时(采集中显示)
```

### 4. 前端 `App.jsx` — 传递 deviceId 状态

**文件**: `frontend/src/components/App.jsx`

**改什么**: 无需大改。LiveMonitor 内部管理设备选择状态即可，`isCollecting` 等全局状态不变。

### 5. 前端 `LiveMonitor.css` — 新增样式

**文件**: `frontend/src/components/LiveMonitor.css`

**改什么**: 增加设备选择下拉框样式、倒计时显示样式、时长选择器样式

---

## 数据流

```
用户选择设备 → LiveMonitor.setState(selectedDevice)
用户选择时长 → LiveMonitor.setState(duration)
点击"开始采集"
  → POST /api/collect/start { packageName, deviceId, intervalMs, durationMs }
  → 后端: collector.setDevice(deviceId) → collector.startCollecting(..., durationMs)
  → 后端: setTimeout 到时自动 stopCollecting
  → WebSocket 推送数据 → 前端实时更新图表
  → 前端: 倒计时每秒递减，到 0 时显示"采集完成"
用户手动点击"停止采集"
  → POST /api/collect/stop
```

---

## 验证步骤

1. 连接两台设备（USB + 无线），打开实时采集页，确认设备下拉框出现并列出了两台设备
2. 选择不同设备，确认采集的数据来自对应设备
3. 设置采集时长 10 秒，点击开始，确认倒计时显示、10 秒后自动停止
4. 选择"无限时长"，确认手动点击停止才结束
5. 仅一台设备时，确认界面不显示多余的下拉框（或不强制选择）