# Plan: Dashboard 自动监控 + 包名跨页面记忆 + PDF 乱码修复

## Summary

三项改动：Dashboard 监控面板输入包名后自动开始监控（移除开始按钮）、包名输入框跨页面记忆（localStorage）、PDF 中文字体乱码修复。LiveMonitor 实时采集页面保持不变。

---

## Current State Analysis

### 1. Dashboard 监控面板 (`frontend/src/components/Dashboard.jsx`)

- 已有包名输入框 + "开始监控" 按钮，调用 `/api/monitor/start`
- 已有 "停止监控" 按钮
- `monitorPackageName` 是组件内部 state，切页面丢失
- 有 `isMonitoring` 本地状态管理监控生命周期

### 2. LiveMonitor 实时采集 (`frontend/src/components/LiveMonitor.jsx`)

- 保持不变，保留开始采集按钮和时长设置

### 3. App.jsx 状态传递

- `isCollecting` 在 App 层管理，Dashboard 和 LiveMonitor 共享
- Dashboard 的 `isMonitoring` 是本地状态，不与 App 层同步
- 两个页面各有一个 packageName 输入框，互不关联

### 4. PDF 乱码 (`backend/utils/report-generator.js`)

- `PDFDocument` 默认 Helvetica 字体无 CJK 字形
- 系统存在 `C:\Windows\Fonts\simhei.ttf`（TTF 格式，支持中文）

---

## Proposed Changes

### Change 1: Dashboard 自动监控

**文件**: `frontend/src/components/Dashboard.jsx`

**What**: 输入包名后自动开始监控，移除"开始监控"按钮

**How**:
1. 新增 `useEffect` 监听 `monitorPackageName`：
   - 当 `monitorPackageName` 非空、`!isMonitoring`、`!isCollecting` 时，延迟 600ms 自动调用 `startMonitor()`
   - 使用 `useRef('initialLoad')` 标记首次加载，首次加载时不自动触发（防止从 localStorage 恢复的包名自动开始）
   - 清理函数取消 debounce timer
2. 移除 "开始监控" 按钮（`<button className="cyber-button success">`）
3. Dashboard 的 `isMonitoring` 状态提升到 App.jsx（与 `isCollecting` 同级），因为：
   - 侧边栏的采集中指示器需要感知监控状态
   - `collection-stopped` WebSocket 事件需要同时重置 `isMonitoring`
4. 保留 "停止监控" 按钮

**Why**: 简化监控面板操作，输入包名即开始监控

### Change 2: 包名跨页面记忆

**文件**: `frontend/src/App.jsx`, `frontend/src/components/Dashboard.jsx`, `frontend/src/components/LiveMonitor.jsx`

**What**: 两个页面的包名输入框都持久化到 localStorage，切换页面后保留

**How**:
1. **App.jsx**: 
   - 新增 `monitorPackageName` 状态（Dashboard 用），从 `localStorage.getItem('dashboard_packageName')` 初始化
   - 新增 `livePackageName` 状态（LiveMonitor 用），从 `localStorage.getItem('live_packageName')` 初始化
   - 将两个状态和 setter 通过 props 传给各自组件
2. **Dashboard.jsx**: 
   - 从 props 接收 `monitorPackageName` 和 `setMonitorPackageName`（替代内部 useState）
   - onChange 时同步 localStorage：`localStorage.setItem('dashboard_packageName', value)`
3. **LiveMonitor.jsx**:
   - 从 props 接收 `packageName` 和 `setPackageName`（替代内部 useState）
   - onChange 时同步 localStorage：`localStorage.setItem('live_packageName', value)`
   - `syncCollectionStatus` 中如后端返回 packageName，也更新 localStorage

**Why**: 两个页面各自记住自己的包名，切换页面不丢失

### Change 3: PDF 中文字体乱码修复

**文件**: `backend/utils/report-generator.js`, `backend/fonts/` (新建)

**What**: 注册中文字体，修复 PDF 中文乱码

**How**:
1. 复制 `C:\Windows\Fonts\simhei.ttf` 到 `backend/fonts/simhei.ttf`
2. 在 `generatePDF()` 中，创建 doc 后注册字体：`doc.registerFont('CJK', 'fonts/simhei.ttf')`
3. 设置默认字体：`doc.font('CJK')`（放在 `doc.fontSize(24)` 之前）
4. 所有中文文本自动使用 CJK 字体渲染

**Why**: PDFKit 默认字体无 CJK 字形

---

## App.jsx 状态变更汇总

```
新增状态:
  isMonitoring     → Dashboard 监控状态（用于侧边栏指示器）
  monitorPackageName → Dashboard 包名（localStorage 记忆）
  livePackageName  → LiveMonitor 包名（localStorage 记忆）

新增 WebSocket 处理:
  collection-stopped → 同时重置 isMonitoring 和 isCollecting

Dashboard props 新增:
  isMonitoring, setIsMonitoring, monitorPackageName, setMonitorPackageName

LiveMonitor props 变更:
  packageName → 从内部 useState 改为 props
```

---

## Verification

1. **Dashboard 自动监控**: 打开首页 → 输入包名 → 600ms 后自动开始监控，指标卡片显示实时数据
2. **Dashboard 停止**: 点击停止监控 → 监控停止，包名输入框恢复可编辑
3. **包名记忆**: Dashboard 输入包名 → 切换到实时采集页（输入另一个包名）→ 切回 Dashboard → 包名仍保留
4. **LiveMonitor 不变**: 实时采集页的"开始采集"按钮、时长设置等交互完全不变
5. **PDF 乱码**: 采集完成后导出 PDF → 打开 PDF，所有中文正常显示
6. **项目检查**: 启动前后端无报错 → 完整走一遍采集+导出流程