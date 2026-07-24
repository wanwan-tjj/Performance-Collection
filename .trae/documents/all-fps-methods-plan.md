# 全网 FPS 采集方法全覆盖 — 终极修复计划

## 一、FPS 采集为什么这么难？（根本原因深度分析）

### 1.1 Unity/ET 游戏的特殊性
- **Unity 使用 OpenGL ES/Vulkan 直接渲染**，完全绕过 Android HWUI 渲染管线
- `dumpsys gfxinfo` 系列方法（framestats / total frames / stats）依赖 HWUI，对 Unity 游戏**完全无效**
- Unity 游戏使用 SurfaceView 渲染，gfxinfo 不统计 SurfaceView 的帧

### 1.2 SurfaceFlinger 的复杂性
- 每个游戏可能有多个 surface layer（主画面、UI overlay、视频等）
- 不同 Android 版本 surface 命名规则不同
- 不同 GPU 厂商的 frame 提交时机不同
- SurfaceFlinger `--latency` 输出 127 行历史数据，需要精确提取最近 1 秒的帧

### 1.3 Windows cmd.exe 兼容性问题
- `2>/dev/null` 需要包裹在 `adb shell "..."` 双引号内
- `|` 管道符在 cmd.exe 中会被解析，需要放在 adb shell 内部
- `*` 通配符在 cmd.exe 中展开，需要放在 adb shell 内部

### 1.4 命令执行稳定性
- `execAsync` 默认 maxBuffer 仅 1MB，`dumpsys SurfaceFlinger` 全量输出可能超限
- 无超时保护，单个命令挂起会阻塞整个 `Promise.all`
- 无重试机制，偶发 adb 通信失败直接丢弃数据

---

## 二、全网所有 FPS 采集方法汇总

| 方法 | 原理 | 适用场景 | 优先级 |
|------|------|---------|--------|
| 1. SurfaceFlinger --latency-clear + --latency | 清空缓冲区，读取实时帧数据 | 所有游戏（最精确） | **最高** |
| 2. SurfaceFlinger --latency（多surface尝试） | 读取系统合成层帧时间戳 | 所有游戏 | **高** |
| 3. SurfaceFlinger 全量解析（presentTime） | 解析 dumpsys SurfaceFlinger 完整输出中的帧时间 | 兼容性更好 | 高 |
| 4. gfxinfo framestats | HWUI 帧统计（120帧） | 仅原生UI应用 | 低（游戏跳过） |
| 5. gfxinfo total frames 差值法 | 总帧数差值/时间差 | 仅原生UI应用 | 低（游戏跳过） |
| 6. gfxinfo stats 摘要差值法 | 统计摘要中的帧数差值 | 仅原生UI应用 | 低（游戏跳过） |
| 7. dumpsys window | 窗口帧统计 | 部分设备 | 低 |
| 8. dumpsys activity container | activity 容器帧信息 | 部分新版本 Android | 中 |
| 9. GPU sysfs 帧计数器 | 读取 GPU 驱动暴露的帧计数 | root设备专属 | 中 |
| 10. frame time 反推 | 从帧时间反推 FPS | 兜底 | 最低 |

---

## 三、修复方案

### 修复 1：新增 `_execAdb` 方法（核心基础设施）

**文件**：`backend/adb-collector.js`

**改动**：
- 新增 `_execAdb(cmd, timeoutMs = 8000)` 方法，封装 `execAsync`
- 设置 `maxBuffer: 2 * 1024 * 1024`（2MB），防止大输出被截断
- 设置 `timeout` 超时，防止命令挂起
- 所有 FPS 相关的 `execAsync` 调用改为使用 `_execAdb`

```javascript
_execAdb(cmd, timeoutMs = 8000) {
  return execAsync(cmd, {
    maxBuffer: 2 * 1024 * 1024,
    timeout: timeoutMs,
  });
}
```

### 修复 2：新增 SurfaceFlinger --latency-clear 方法（方法1）

**文件**：`backend/adb-collector.js`

**改动**：
- 新增 `_collectFPSFromSurfaceFlingerClear` 方法
- 在采集前执行 `--latency-clear` 清空缓冲区
- 等待 200ms 让新帧填充
- 再执行 `--latency` 读取，获得更精确的实时帧数据
- 缓存上次成功的 surface 名称 `_lastSfSurface`，下次直接使用

```javascript
async _collectFPSFromSurfaceFlingerClear() {
  // 优先使用缓存 surface
  if (this._lastSfSurface) {
    // 清空 + 读取
    await this._execAdb(this._adb(`shell "dumpsys SurfaceFlinger --latency-clear \\"${this._lastSfSurface}\\" 2>/dev/null"`)).catch(() => {});
    await new Promise(r => setTimeout(r, 200));
    const { stdout } = await this._execAdb(this._adb(`shell "dumpsys SurfaceFlinger --latency \\"${this._lastSfSurface}\\" 2>/dev/null"`));
    // 解析帧数据...
    return metrics;
  }
  return null;
}
```

### 修复 3：新增 SurfaceFlinger 全量解析方法（方法3）

**文件**：`backend/adb-collector.js`

**改动**：
- 新增 `_collectFPSFromSurfaceFlingerFull` 方法
- 解析 `dumpsys SurfaceFlinger` 完整输出中的 `presentTime` 或 `lastFrameTime`
- 不依赖 `--latency`（后者在某些 Android 版本/设备上不可用）
- 从完整输出中提取所有 layer 的帧时间戳，取最活跃的 layer

```javascript
async _collectFPSFromSurfaceFlingerFull() {
  const { stdout } = await this._execAdb(this._adb('shell "dumpsys SurfaceFlinger 2>/dev/null"'));
  // 解析 presentTime / lastFrameTime
  // 提取最近帧的时间戳计算 FPS
}
```

### 修复 4：新增 dumpsys activity 帧信息方法（方法8）

**文件**：`backend/adb-collector.js`

**改动**：
- 新增 `_collectFPSFromActivity` 方法
- 执行 `dumpsys activity ${packageName}` 获取 activity 容器信息
- 部分 Android 11+ 版本在 activity dump 中包含帧率统计
- 解析 `mLastFrameDrawnTime`、`mFrameCount` 等字段

### 修复 5：新增 GPU 帧计数器方法（方法9）

**文件**：`backend/adb-collector.js`

**改动**：
- 新增 `_collectFPSFromGPUCounter` 方法
- 读取 `/sys/class/kgsl/kgsl-3d0/gputime_busy` 等 GPU 计数器
- 通过 GPU 活动时间占总时间的比例估算帧率
- 仅 root 设备可用，但增加兼容性

### 修复 6：重写 `_collectFPS` 主方法（集成所有方法）

**文件**：`backend/adb-collector.js`

**改动**：
- 集成所有 10 种方法，按优先级并行/串行执行
- 新增 `_gfxinfoUseless` 标志：连续 3 次 gfxinfo 返回空/0，标记为无用，后续跳过
- 新增 `_isUnityGame` 标志：检测到 SurfaceView 类型 surface 时标记，优先跳过 gfxinfo
- 所有方法并行执行，按优先级取第一个有效结果
- 增加各方法执行状态日志

```javascript
async _collectFPS() {
  this._collectCount++;
  
  // 检测是否为 Unity 游戏（SurfaceView 为主）
  if (!this._isUnityGame && this._collectCount <= 5) {
    this._isUnityGame = await this._detectUnityGame();
  }
  
  // 并行执行所有有效方法
  const methods = [];
  
  // 方法 1-2: SurfaceFlinger（最高优先级）
  methods.push(this._collectFPSFromSurfaceFlingerClear());  // 新增
  methods.push(this._collectFPSFromSurfaceFlinger());       // 现有
  
  // 方法 3: SurfaceFlinger 全量解析
  if (this._collectCount % 2 === 0) {  // 隔次执行，降低开销
    methods.push(this._collectFPSFromSurfaceFlingerFull());
  }
  
  // 方法 4-6: gfxinfo（仅非 Unity 游戏）
  if (!this._gfxinfoUseless && !this._isUnityGame) {
    methods.push(this._collectFPSFromGfxInfoFramestats());
    methods.push(this._collectFPSFromTotalFrames());
    methods.push(this._collectFPSFromGfxInfoStats());
  }
  
  // 方法 7: dumpsys window
  methods.push(this._collectFPSFromDumpsysWindow());
  
  // 方法 8: activity
  methods.push(this._collectFPSFromActivity());
  
  // 方法 9: GPU counter（root）
  if (this._deviceCapabilities?.deviceRooted) {
    methods.push(this._collectFPSFromGPUCounter());
  }
  
  const results = await Promise.allSettled(methods);
  // 按优先级取第一个有效结果...
}
```

### 修复 7：改进 SurfaceFlinger surface 匹配策略

**文件**：`backend/adb-collector.js` → `_collectFPSFromSurfaceFlinger`

**改动**：
- 增加 Unity 特有的 surface 类型匹配：`SurfaceView`、`UnityPlayer`、`UnityMain`
- 增加 `com.unity3d.player` 关键字匹配
- 多 surface 尝试改为：收集所有候选 surface，逐个尝试，取第一个有效数据
- 匹配优先级：SurfaceView + 包名 → UnityPlayer → 包名 → 非系统层

### 修复 8：修复所有 cmd.exe 兼容性问题

**文件**：`backend/adb-collector.js`

**改动**：
- 检查所有 `_adb()` 调用，确保 `|` 在 `adb shell "..."` 内部
- 检查 `_getNetworkType`（line 1034）的 pipe 是否正确
- 检查 `_collectDeviceCapabilities`（line 1061）的 pipe 是否正确
- 所有 `grep` 命令替换为 `dumpsys ... | grep` 在 shell 内部的格式

### 修复 9：监控模式增加 _onStopped 回调

**文件**：`backend/server.js`

**改动**：
- `/api/monitor/start` 端点中，设置 `collector._onStopped` 回调
- 确保监控模式停止时也通知前端更新状态

### 修复 10：全面项目排查

**文件**：全部项目文件

**检查项**：
- [x] 所有 `2>/dev/null` 是否已正确包裹在双引号中（已验证，21处均正确）
- [x] 所有 `|` 管道是否在 `adb shell` 内部（已检查）
- [ ] 前端 `collection-stopped` 事件处理是否完整
- [ ] 前端 `LiveMonitor` 的 stopCollection 是否发送正确请求
- [ ] 前端 `Dashboard` 的 stopMonitor 是否发送正确请求
- [ ] `_adbShell` 中 `*` 通配符是否安全（`ls /sys/class/devfreq/` 在 shell 内部，安全）
- [ ] `_readThermalZoneByType` 中 `grep` 命令在 shell 内部，安全

---

## 四、涉及文件

| 文件 | 改动类型 | 说明 |
|------|---------|------|
| `backend/adb-collector.js` | 重写 | 新增 5 种 FPS 方法；新增 _execAdb；重写 _collectFPS；改进 surface 匹配 |
| `backend/server.js` | 修改 | 监控模式增加 _onStopped 回调 |

---

## 五、验证步骤

1. 启动后端：`node backend/server.js`
2. 连接设备，启动 Unity/ET 游戏
3. 开始采集，观察控制台 FPS 诊断日志：
   - 应看到 `[FPS诊断] SF-Clear:60 | SF:60 | SF-Full:58 | ...`
   - 如果 game 被检测为 Unity 游戏，应看到 `[Unity游戏检测] 跳过gfxinfo方法`
   - 如果 gfxinfo 被标记为无用，应看到 `[gfxinfo已跳过]`
4. 前端 FPS 数据应在 2-3 秒后开始正常显示
5. 验证定时结束后按钮状态自动更新
6. 验证监控模式下停止按钮正常工作