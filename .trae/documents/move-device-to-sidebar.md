# 设备管理移至侧边栏方案

## 摘要

舍弃独立的设备管理页面（`/device` 路由），将 ADB 服务状态和已连接设备直接显示在左侧栏中。多设备时使用下拉框选择，无线调试功能移除。

---

## 一、现状分析

### 1.1 当前架构

```
App.jsx
├── 侧边栏 (sidebar)
│   ├── Logo
│   ├── 导航 (5项): 监控面板 | 实时采集 | 数据图表 | 测试报告 | 设备管理  ← 删除"设备管理"
│   └── Footer: ADB 状态点 + 采集指示灯
│
└── 主内容区
    └── Routes
        ├── /        → Dashboard
        ├── /live    → LiveMonitor
        ├── /charts  → DataCharts
        ├── /report  → ReportGenerator
        └── /device  → DeviceManager  ← 删除此路由
```

### 1.2 当前 DeviceManager 功能

| 功能 | 去向 |
|------|------|
| ADB 服务状态检测 | → 移到侧边栏 |
| 设备列表 + 选择 | → 移到侧边栏（下拉框） |
| 设备信息展示 | → 移到侧边栏 |
| 无线调试 (IP 连接) | → 移除 |
| 连接指南 | → 移除 |
| 重启 ADB 按钮 | → 移到侧边栏 |

### 1.3 关键状态

- `adbStatus` — 已在 `App.jsx` 中，通过 `/api/adb/status` 获取
- `deviceInfo` — 已在 `App.jsx` 中，通过 `/api/adb/devices` 获取
- `devices` — 当前在 `DeviceManager.jsx` 中，需提升到 `App.jsx`
- `selectedDevice` — 当前在 `DeviceManager.jsx` 中，需提升到 `App.jsx`

---

## 二、设计稿

### 2.1 侧边栏新布局

```
┌─────────────────────┐
│  ⚡ GAMESCOPE        │  ← Logo (不变)
│  性能采集系统         │
├─────────────────────┤
│  ▸ 监控面板          │  ← 导航 (4项)
│  ▸ 实时采集          │
│  ▸ 数据图表          │
│  ▸ 测试报告          │
├─────────────────────┤
│  ── 设备 ──  🔄     │  ← 设备区域标题 + 刷新按钮
│                     │
│  ● ADB 已连接        │  ← ADB 状态指示
│                     │
│  ┌─────────────────┐│
│  │ 📱 device_001 ▼ ││  ← 设备下拉框 (多设备时)
│  └─────────────────┘│
│                     │
│  Xiaomi 12          │  ← 设备信息
│  Android 14         │
│                     │
│  [重启 ADB]         │  ← 仅 ADB 异常时显示
├─────────────────────┤
│  ● 采集中 ● REC     │  ← Footer (不变)
└─────────────────────┘
```

### 2.2 下拉框交互

**单设备**：自动选中，显示设备 ID 文本（不可下拉）
**多设备**：显示下拉框，列出所有设备，选中后调用 `/api/adb/select-device`

---

## 三、详细修改

### 3.1 文件：`frontend/src/App.jsx`

#### 修改点 1：新增状态和逻辑

在 `AppContent` 组件中新增：

```javascript
// 设备管理状态
const [devices, setDevices] = useState([]);
const [selectedDevice, setSelectedDevice] = useState('');
const [deviceInfo, setDeviceInfo] = useState(null);

// 加载设备列表
const loadDevices = async () => {
  try {
    const res = await fetch('/api/adb/devices');
    if (!res.ok) throw new Error('无法获取设备');
    const data = await res.json();
    setDevices(data.devices || []);
    if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
    // 如果没有选中设备，自动选中第一个
    if (!selectedDevice && data.devices && data.devices.length > 0) {
      setSelectedDevice(data.devices[0].id);
    }
  } catch {
    setDevices([]);
  }
};

// 选择设备
const handleSelectDevice = async (deviceId) => {
  try {
    await fetch('/api/adb/select-device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    setSelectedDevice(deviceId);
  } catch {}
};

// 重启 ADB
const handleRestartADB = async () => {
  try {
    await fetch('/api/adb/restart-server', { method: 'POST' });
    setTimeout(() => {
      checkADB();
      loadDevices();
    }, 1500);
  } catch {}
};

// 初始化时加载设备
useEffect(() => {
  loadDevices();
}, []);
```

#### 修改点 2：修改导航项

```javascript
const navItems = [
  { path: '/', icon: <Activity size={18} />, label: '监控面板' },
  { path: '/live', icon: <Gauge size={18} />, label: '实时采集' },
  { path: '/charts', icon: <BarChart3 size={18} />, label: '数据图表' },
  { path: '/report', icon: <FileText size={18} />, label: '测试报告' },
  // 删除 { path: '/device', icon: <Settings size={18} />, label: '设备管理' },
];
```

#### 修改点 3：侧边栏新增设备区域

在 `sidebar-nav` 和 `sidebar-footer` 之间插入：

```jsx
{/* 设备区域 */}
<div className="sidebar-device">
  <div className="sidebar-device-header">
    <span className="sidebar-device-title">设备</span>
    <button className="sidebar-refresh-btn" onClick={loadDevices} title="刷新">
      <RefreshCw size={12} />
    </button>
  </div>

  {/* ADB 状态 */}
  <div className="sidebar-adb-status">
    <span className={`status-dot ${adbStatus.checking ? 'idle' : adbStatus.available ? 'active' : 'inactive'}`} />
    <span className="sidebar-adb-text">
      {adbStatus.checking ? '检测中...' : adbStatus.available ? 'ADB 已连接' : 'ADB 未连接'}
    </span>
    {!adbStatus.checking && !adbStatus.available && (
      <button className="sidebar-restart-btn" onClick={handleRestartADB} title="重启 ADB">
        <RefreshCw size={11} />
      </button>
    )}
  </div>

  {/* 设备选择 */}
  {devices.length === 0 ? (
    <div className="sidebar-no-device">未检测到设备</div>
  ) : devices.length === 1 ? (
    <div className="sidebar-single-device">
      <Smartphone size={14} />
      <span className="sidebar-device-id">{devices[0].id}</span>
      <span className={`sidebar-device-online ${devices[0].status === 'device' ? 'online' : 'offline'}`}>
        {devices[0].status === 'device' ? '在线' : devices[0].status}
      </span>
    </div>
  ) : (
    <select
      className="sidebar-device-select"
      value={selectedDevice}
      onChange={e => handleSelectDevice(e.target.value)}
    >
      {devices.map(d => (
        <option key={d.id} value={d.id}>
          {d.isWireless ? '📶' : '📱'} {d.id} ({d.status === 'device' ? '在线' : d.status})
        </option>
      ))}
    </select>
  )}

  {/* 设备信息 */}
  {deviceInfo && (
    <div className="sidebar-device-info">
      <span className="sidebar-device-model">{deviceInfo.brand} {deviceInfo.model}</span>
      <span className="sidebar-device-android">Android {deviceInfo.androidVersion}</span>
    </div>
  )}
</div>
```

#### 修改点 4：删除路由

移除：
```jsx
<Route path="/device" element={<DeviceManager adbStatus={adbStatus} onRefresh={checkADB} />} />
```

#### 修改点 5：删除 import

移除：
```jsx
import DeviceManager from './components/DeviceManager';
```

新增 import：
```jsx
import { RefreshCw, Smartphone } from 'lucide-react';
```

#### 修改点 6：sidebar-footer 简化

移除旧的 ADB 状态显示（已在新的设备区域中显示），只保留采集指示器：

```jsx
<div className="sidebar-footer">
  {(isCollecting || isMonitoring) && (
    <div className="collecting-indicator">
      <div className="collecting-pulse" />
      <span>{isMonitoring ? '监控中' : '采集中'}</span>
    </div>
  )}
</div>
```

### 3.2 文件：`frontend/src/App.css`

#### 新增样式

```css
/* ===== Sidebar Device Section ===== */
.sidebar-device {
  padding: 12px 16px;
  border-top: 1px solid var(--border-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sidebar-device-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sidebar-device-title {
  font-family: var(--font-display);
  font-size: 10px;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 2px;
}

.sidebar-refresh-btn {
  background: none;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
  transition: all 0.2s;
}

.sidebar-refresh-btn:hover {
  color: var(--accent-cyan);
  background: rgba(0, 240, 255, 0.1);
}

/* ADB 状态 */
.sidebar-adb-status {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sidebar-adb-text {
  font-size: 11px;
  color: var(--text-secondary);
  flex: 1;
}

.sidebar-restart-btn {
  background: none;
  border: 1px solid var(--accent-red);
  color: var(--accent-red);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 10px;
  transition: all 0.2s;
}

.sidebar-restart-btn:hover {
  background: rgba(255, 68, 102, 0.1);
}

/* 无设备 */
.sidebar-no-device {
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
  padding: 8px;
}

/* 单设备显示 */
.sidebar-single-device {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--bg-input);
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
}

.sidebar-device-id {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-primary);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-device-online {
  font-family: var(--font-mono);
  font-size: 9px;
  padding: 2px 6px;
  border-radius: 8px;
}

.sidebar-device-online.online {
  background: rgba(0, 255, 136, 0.1);
  color: var(--accent-green);
  border: 1px solid rgba(0, 255, 136, 0.2);
}

.sidebar-device-online.offline {
  background: rgba(255, 68, 102, 0.1);
  color: var(--accent-red);
  border: 1px solid rgba(255, 68, 102, 0.2);
}

/* 多设备下拉框 */
.sidebar-device-select {
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 8px 10px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  outline: none;
  cursor: pointer;
  width: 100%;
  transition: border-color 0.3s;
}

.sidebar-device-select:focus {
  border-color: var(--accent-cyan);
  box-shadow: 0 0 0 2px rgba(0, 240, 255, 0.1);
}

.sidebar-device-select option {
  background: var(--bg-primary);
  color: var(--text-primary);
}

/* 设备信息 */
.sidebar-device-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 0;
}

.sidebar-device-model {
  font-size: 11px;
  color: var(--text-secondary);
}

.sidebar-device-android {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-muted);
}
```

### 3.3 文件：`frontend/src/components/DeviceManager.jsx`

直接删除（或保留但不使用，由开发者决定）。

### 3.4 文件：`frontend/src/components/DeviceManager.css`

保留（不删除，因为已被 `App.css` 新样式替代，但删除也不影响）。

---

## 四、修改汇总

| 序号 | 文件 | 修改类型 | 描述 |
|------|------|---------|------|
| 1 | `App.jsx` | 新增 ~40 行 | 设备状态、`loadDevices`、`handleSelectDevice`、`handleRestartADB` |
| 2 | `App.jsx` | 新增 ~40 行 | 侧边栏设备区域 JSX |
| 3 | `App.jsx` | 删除 ~5 行 | 移除 DeviceManager import、路由、navItem |
| 4 | `App.jsx` | 修改 ~5 行 | sidebar-footer 简化 |
| 5 | `App.css` | 新增 ~120 行 | 侧边栏设备区域样式 |
| 6 | `DeviceManager.jsx` | 删除 | 不再需要（可选保留） |

---

## 五、假设与决策

1. **无线调试移除**：用户确认无线调试功能不需要保留
2. **连接指南移除**：使用说明文档不再需要
3. **单设备自动选中**：只有一个设备时，自动选中该设备，无需手动操作
4. **设备下拉框**：仅多设备时显示 `<select>` 下拉框，单设备时显示设备 ID 文本
5. **ADB 重启按钮**：仅在 ADB 不可用时显示，常态隐藏
6. **设备信息显示**：选中设备后，在侧边栏显示品牌、型号、Android 版本

---

## 六、验证步骤

1. 启动前端，确认侧边栏显示设备区域
2. 检查 ADB 状态指示是否正确（绿/黄/红）
3. 连接单设备，确认显示设备 ID 文本（非下拉框）
4. 连接多设备，确认显示下拉框，切换设备后检查 API 调用
5. 确认 `/device` 路由不可访问
6. 确认其他页面（监控面板、实时采集等）正常使用设备选择