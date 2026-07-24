# 深度修复 FPS 采集 — 根本原因分析与全面排查

## 核心问题：为什么 FPS 采集这么难？

### 根本原因

**Unity/ET 游戏不使用 Android HWUI 渲染管线**。`dumpsys gfxinfo` 是 Android 为 HWUI（原生 UI 框架）设计的帧统计工具。Unity 使用自己的渲染引擎（OpenGL ES/Vulkan），完全绕过 HWUI，因此：

- `dumpsys gfxinfo framestats` → 无数据（空 `---PROFILEDATA---`）
- `dumpsys gfxinfo` "Total frames rendered" → 通常为 0 或不存在
- `dumpsys gfxinfo` "Stats since" → 通常为空

**结论：5 种 FPS 采集方法中，方法 2/3/4（gfxinfo 系列）对 Unity 游戏完全无效。唯一可靠的是方法 1（SurfaceFlinger `--latency`），它工作在系统合成层，不依赖应用渲染管线。**

### 当前 SurfaceFlinger 方法的缺陷

1. **Surface 匹配不够激进**：4 级匹配策略可能仍无法匹配到 Unity 游戏的 surface（如 `SurfaceView - com.example.game/com.unity3d.player.UnityPlayerActivity#0`）
2. **只尝试一个 surface**：匹配到第一个 surface 后如果 `--latency` 返回空数据，就直接放弃
3. **未使用 `--latency-clear`**：不清空缓冲区，导致读取到的是历史累积帧数据，而非最近 1 秒的帧
4. **`2>/dev/null` 在 Windows cmd.exe 中的兼容性**：已通过双引号包裹修复，但需要验证
5. **`execAsync` 默认 maxBuffer 只有 1MB**：`dumpsys SurfaceFlinger` 完整输出可能超过此限制

### 其他发现的问题

1. **`_adbShell` 不处理特殊字符**：`*`、`|` 等字符在 cmd.exe 中可能被误解析
2. **`_getNetworkType` 的 pipe 已修复**，但 `_adbShellNoError` 中的 `cat /sys/class/devfreq/*/load` 的 `*` 在 cmd.exe 中可能被通配
3. **缺少 FPS 采集超时保护**：如果某个 adb 命令挂起，整个 `Promise.all` 会卡住
4. **前端大盘监控模式也使用相同的 collect 方法**，但监控模式未设置 `_onStopped` 回调

---

## 修复方案

### 修复 1：重写 SurfaceFlinger FPS 采集（核心）

**文件**：`backend/adb-collector.js` → `_collectFPSFromSurfaceFlinger`

**改动**：
- 新增 `_collectFPSFromSurfaceFlingerClear` 方法：先执行 `--latency-clear` 清空缓冲区，等待 200ms，再执行 `--latency` 读取（获得更精确的实时帧数据）
- Surface 匹配增加第 5 级策略：匹配 `SurfaceView` 类型（Unity 游戏最常见的 surface 类型）
- 多 surface 尝试：不再只匹配一个 surface，而是收集所有候选 surface，逐个尝试 `--latency`，取第一个返回有效数据的
- 增加 `_lastSfSurface` 缓存：上次成功匹配的 surface 名称，下次直接使用（跳过 `--list` 步骤）
- 添加详细的 surface 匹配诊断日志

### 修复 2：智能跳过 gfxinfo 方法

**文件**：`backend/adb-collector.js` → `_collectFPS`

**改动**：
- 新增 `_gfxinfoUseless` 标志：如果连续 3 次 `dumpsys gfxinfo` 返回 "Total frames rendered: 0" 或不存在，标记为无用
- 标记后，`_collectFPS` 不再并行调用 `_collectFPSFromGfxInfoFramestats`、`_collectFPSFromTotalFrames`、`_collectFPSFromGfxInfoStats`，节省时间
- 诊断日志中增加 `gfxinfoSkipped` 状态

### 修复 3：增加 execAsync 超时和 maxBuffer

**文件**：`backend/adb-collector.js`

**改动**：
- 新建 `_execAdb(cmd, timeoutMs = 8000)` 方法：封装 `execAsync`，增加 `maxBuffer: 2 * 1024 * 1024`（2MB）和 `timeout` 选项
- 所有 FPS 相关的 `execAsync` 调用改为使用 `_execAdb`
- 超时后返回空，避免单个命令挂起阻塞整个 `Promise.all`

### 修复 4：_adbShell 增加特殊字符保护

**文件**：`backend/adb-collector.js`

**改动**：
- `_adbShell` 和 `_adbShellNoError` 中，如果 cmd 包含 `*`、`|`、`>`、`<`、`&` 等特殊字符，自动包裹为 `adb shell "cmd"`
- 添加 `_adbShellQuoted(cmd)` 方法，专门用于可能包含特殊字符的命令

### 修复 5：监控模式也设置 _onStopped

**文件**：`backend/server.js`

**改动**：
- `/api/monitor/start` 端点中，设置 `collector._onStopped` 回调，确保监控模式停止时也通知前端

### 修复 6：全面项目排查

**文件**：所有项目文件

**检查项**：
- 所有 `2>/dev/null` 是否已正确包裹在双引号中
- 所有 `|` 管道是否在 `adb shell` 内部
- 所有 `*` 通配符是否在 `adb shell` 内部
- 前端组件是否正确处理 `collection-stopped` 事件
- 前端 `LiveMonitor` 的 `socket` prop 是否被正确传递和使用
- 前端 `Dashboard` 的监控模式停止按钮是否正常工作

---

## 涉及文件

| 文件 | 改动类型 | 说明 |
|------|---------|------|
| `backend/adb-collector.js` | 重写 | 核心 FPS 采集逻辑重构；增加超时/maxBuffer；智能跳过 gfxinfo |
| `backend/server.js` | 修改 | 监控模式增加 _onStopped 回调 |
| `frontend/src/components/LiveMonitor.jsx` | 检查 | 验证 socket 使用和状态更新 |
| `frontend/src/components/Dashboard.jsx` | 检查 | 验证监控停止按钮 |
| `frontend/src/App.jsx` | 检查 | 验证 collection-stopped 事件处理 |

---

## 验证步骤

1. 启动后端，观察控制台日志
2. 连接设备，启动游戏
3. 开始采集，观察 FPS 诊断日志：
   - 应看到 `[FPS诊断] SF:60 | FS:null | TF:null | ST:null | WD:null`（SurfaceFlinger 成功，gfxinfo 跳过）
   - 如果 gfxinfo 被标记为无用，应看到 `[gfxinfo已跳过]` 日志
4. 前端 FPS 数据应在 2-3 秒后开始正常显示
5. 设置 30 秒定时采集，验证结束后按钮状态自动更新