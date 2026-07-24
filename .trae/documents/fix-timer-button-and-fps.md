# 修复定时器结束按钮状态不更新 & FPS 检测失败

## 问题概述

1. **定时器结束后按钮状态不更新**：后端定时器到期调用 `stopCollecting()` 后，没有通过 WebSocket 通知前端，前端只依赖本地倒计时（但倒计时归零时未更新 `isCollecting` 状态）
2. **FPS 完全检测不到**：`_collectFPS` 方法改为并行调用 5 种采集方式后，存在多个潜在问题导致所有方法均返回空值

---

## 问题根因分析

### 问题1：按钮状态不更新

**根因链路**：
- 后端 `adb-collector.js` 第 1146-1149 行：`setTimeout` 到期后调用 `this.stopCollecting()`，设置 `isCollecting = false`
- 但 `stopCollecting()` 没有通知前端（无 WebSocket 事件发出）
- 前端 `LiveMonitor.jsx` 第 158-165 行：本地倒计时到达 0 时只清除 interval，不调用 `setIsCollecting(false)`
- 前端 `App.jsx` 的 `isCollecting` 状态从未被更新为 false

**修复方向**：
- 后端 `stopCollecting()` 需要能发出 WebSocket 事件
- 前端需要监听 `collection-stopped` 事件

### 问题2：FPS 完全检测不到

**根因1：`2>/dev/null` 在 Windows `cmd.exe` 中被误解析**

`adb-collector.js` 多处使用 `2>/dev/null` 语法，例如：
```javascript
this._adb('shell dumpsys SurfaceFlinger --list 2>/dev/null')
```

在 Windows 上，Node.js 的 `child_process.exec` 默认使用 `cmd.exe` 作为 shell。`cmd.exe` 会将 `2>` 解释为 stderr 重定向，导致：
- `2>/dev/null` 被解释为将 stderr 重定向到名为 `/dev/null` 的文件
- 实际传给 `adb` 的参数可能不包含 `2>/dev/null` 部分
- 对于 `adb shell`，Android 侧的 shell 不再收到 `2>/dev/null`，导致错误信息直接输出到 stdout，污染数据解析

**根因2：`_collectFPS` 并行调用导致状态方法首次全部返回 null**

`_collectFPS` 使用 `Promise.all` 并行调用 5 种方法。其中 `_collectFPSFromTotalFrames` 和 `_collectFPSFromGfxInfoStats` 依赖内部状态（`_lastTotalFrames`、`_lastGfxStats` 等）计算差值。首次调用时，这些状态为 0，两个方法都返回 null。同时 SurfaceFlinger 方法可能因 surface 匹配失败也返回 null。因此首次采集时所有方法都返回 null，FPS 为 0。

**根因3：SurfaceFlinger `--latency` 输出可能为空**

Android 设备权限策略变化，`dumpsys SurfaceFlinger --latency` 在某些设备上可能返回空或受限数据。

**根因4：缺少诊断日志**

所有 FPS 采集方法都静默返回 null，无法定位具体哪个环节失败。

---

## 修复方案

### 修复1：后端 stopCollecting 通知前端

**文件**：`backend/server.js`

**改动**：
- 在 `/api/collect/stop` 和 `/api/monitor/stop` 端点中，`stopCollecting()` 调用后，通过 `io.emit('collection-stopped')` 通知所有客户端
- 新增统一的 emit 机制，确保前端能收到采集停止事件

**文件**：`backend/adb-collector.js`

**改动**：
- `stopCollecting()` 方法增加可选的回调参数 `onStopped`，在停止时调用
- 在 `startCollecting` 的定时器 `setTimeout` 中，停止后也触发该回调

**文件**：`frontend/src/App.jsx`

**改动**：
- 新增 `socket.on('collection-stopped')` 监听，收到后设置 `isCollecting(false)`、`sessionId(null)`

**文件**：`frontend/src/components/LiveMonitor.jsx`

**改动**：
- 倒计时归零时，主动调用 `setIsCollecting(false)` 并清除相关状态

### 修复2：替换 `2>/dev/null` 为安全写法

**文件**：`backend/adb-collector.js`

**改动**：
- 将所有 `adb shell` 命令中的 ` 2>/dev/null` 替换为 Android shell 兼容写法 ` > /dev/null 2>&1`（在 Android shell 内部重定向，不被 Windows cmd.exe 干扰）
- 格式：`adb shell "command > /dev/null 2>&1"` 或直接移除重定向，依赖各方法的 try/catch 处理错误

具体位置：
- `_collectFPSFromSurfaceFlinger` 第 164、201 行
- `_collectFPSFromGfxInfoFramestats` 第 238 行
- `_collectFPSFromTotalFrames` 第 276 行
- `_collectFPSFromGfxInfoStats` 第 327 行
- `_collectFPSFromDumpsysWindow` 第 384 行
- `_collectGPU` 多处 `cat ... 2>/dev/null` 调用
- `_collectTemperature` 多处
- `_collectDeviceCapabilities` 多处
- `_findGPUDevfreqLoad` 多处

**方式**：在 `_adbShell` 和 `_adbShellNoError` 中统一处理，添加一个新方法 `_adbShellSafe(cmd)` 用于执行可能失败的命令，自动处理错误输出。

### 修复3：优化 FPS 采集逻辑

**文件**：`backend/adb-collector.js`

**改动**：
- `_collectFPS` 方法中，对 `_collectFPSFromTotalFrames` 和 `_collectFPSFromGfxInfoStats` 进行预热：首次调用时如果返回 null，不视为失败，而是标记为"等待中"
- 增加 `_lastFpsValue` 缓存：如果某次采集所有方法都返回 null/fps=0，使用上一次的 FPS 值（最多缓存 3 次，避免过期数据）
- 为每种 FPS 采集方法添加 `console.log` 诊断输出（标记方法名和结果），方便排查问题

### 修复4：添加诊断日志

**文件**：`backend/adb-collector.js`

**改动**：
- 在 `_collectFPS` 方法中，每 10 次采集输出一次各方法的采集状态
- 在 `_collectFPSFromSurfaceFlinger` 中，输出 surface 匹配结果和帧数据解析结果
- 在 `_collectFPSFromTotalFrames` 中，输出总帧数变化

---

## 涉及文件

| 文件 | 改动类型 | 说明 |
|------|---------|------|
| `backend/server.js` | 修改 | 停止端点增加 WebSocket 通知 |
| `backend/adb-collector.js` | 修改 | 替换 `2>/dev/null`；优化 FPS 采集；增加诊断日志；stopCollecting 增加回调 |
| `frontend/src/App.jsx` | 修改 | 监听 `collection-stopped` 事件 |
| `frontend/src/components/LiveMonitor.jsx` | 修改 | 倒计时归零时更新状态 |

---

## 验证步骤

1. 启动后端和前端服务
2. 设置采集时长为 30 秒，点击"开始采集"
3. 验证：
   - 30 秒后按钮自动变为"开始采集"（状态更新）
   - FPS 数据在第二个采集周期后开始显示（非 0）
   - 后端控制台有 FPS 采集方法的诊断日志输出
4. 检查是否有 `/dev/null` 文件被创建在项目目录下（修复前可能会有）

---

## 假设与决策

- 假设 `2>/dev/null` 在 Windows `cmd.exe` 中确实被误解析（基于 Node.js `child_process.exec` 在 Windows 上使用 cmd.exe 的行为）
- 决定使用 `_adbShellNoError` 统一处理错误，而非在每条命令中加 `2>/dev/null`
- 决定保留 `Promise.all` 并行调用模式（性能优势），但增加 FPS 值缓存来弥补首次调用返回 null 的问题
- 诊断日志使用 `console.log`，不引入额外的日志库