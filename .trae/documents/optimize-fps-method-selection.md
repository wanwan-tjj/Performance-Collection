# FPS 采集方法自适应选择优化方案

## 摘要

当前 `_collectFPS` 每次采集都按固定优先级串行尝试多种方法，大量 ADB 命令被浪费在无效方法上。本方案实现**方法探测→动态选择→失效降级→stop 重置**的完整闭环，每次 `startCollecting` 时自动发现当前设备上有效的方法，后续只调用有效方法，无效方法自动释放。

---

## 一、现状分析

### 1.1 当前 9 种 FPS 方法一览

| 方法名 | 函数 | 核心 ADB 命令 | 依赖条件 | 精度 |
|--------|------|-------------|---------|------|
| `sf-clear` | `_collectFPSFromSurfaceFlingerClear` | `dumpsys SurfaceFlinger --latency-clear` | 需先由 `sf` 方法找到 `_lastSfSurface` | 高（帧间隔） |
| `sf` | `_collectFPSFromSurfaceFlinger` | `dumpsys SurfaceFlinger --list` + `--latency` | 需匹配到 SurfaceFlinger 层 | 高（帧间隔） |
| `sf-full` | `_collectFPSFromSurfaceFlingerFull` | `dumpsys SurfaceFlinger` 全量解析 | 无特殊依赖 | 中（presentTime 估算） |
| `framestats` | `_collectFPSFromGfxInfoFramestats` | `dumpsys gfxinfo <pkg> framestats` | 需应用支持 gfxinfo（非 Unity 游戏） | 高（帧间隔） |
| `totalframes` | `_collectFPSFromTotalFrames` | `dumpsys gfxinfo <pkg>` | 同上 | 低（差值法，仅 fps） |
| `stats` | `_collectFPSFromGfxInfoStats` | `dumpsys gfxinfo <pkg>` | 同上 | 中（差值法） |
| `window` | `_collectFPSFromDumpsysWindow` | `dumpsys window` | 部分设备支持 | 低（瞬时值） |
| `activity` | `_collectFPSFromActivity` | `dumpsys activity <pkg>` | Android 11+ | 低（差值法） |
| `gpu-counter` | `_collectFPSFromGPUCounter` | `cat /sys/class/kgsl/...` | 需 root | 低（GPU 周期估算） |

### 1.2 当前问题

1. **每次采集都跑大量方法**：`_collectFPS` 分 3 个 Tier 串行执行，最多 8 个 ADB 命令
2. **粗粒度禁用**：`_gfxinfoUseless` 一次性禁用所有 gfxinfo 方法，但可能 `totalframes` 有效而 `framestats` 无效
3. **无方法发现机制**：不知道当前设备-应用组合下哪些方法真正有效
4. **状态不持久**：`stopCollecting` 时清除所有状态，下次 `start` 重新盲试

### 1.3 现有状态变量

```javascript
this._isUnityGame = false;      // 是否 Unity 游戏
this._gfxinfoUseless = false;   // gfxinfo 系列是否禁用（粗粒度）
this._gfxinfoFailCount = 0;     // gfxinfo 连续失败计数
this._lastSfSurface = '';       // 缓存的 SF surface 名
```

---

## 二、方案设计

### 2.1 核心思路

```
startCollecting → 探测阶段(3轮) → 稳定阶段(仅用有效方法) → 动态降级 → stopCollecting 重置
```

**三个状态**：
- `unknown` — 尚未探测，初始状态
- `active` — 探测期返回过有效数据，后续正常调用
- `disabled` — 探测期从未有效 / 稳定期连续失败，不再调用

**探测阶段**（前 3 次采集）：所有方法全部运行，收集各方法返回结果
**稳定阶段**（第 4 次起）：只调用 `active` 方法，按优先级排序
**动态降级**：`active` 方法连续 3 次返回空值 → 降为 `disabled`
**生命周期**：`stopCollecting` 时全部重置为 `unknown`，下次 `startCollecting` 重新探测

### 2.2 新增状态变量

```javascript
// 每个方法的状态追踪
this._fpsMethodStates = {};       // { 'sf': 'active', 'framestats': 'disabled', ... }
this._fpsMethodFailCounts = {};   // { 'sf': 0, 'framestats': 3, ... }
this._fpsDiscoveryPhase = true;   // 是否处于探测阶段
this._fpsDiscoveryRound = 0;      // 当前探测轮次
this._fpsDiscoveryResults = {};   // 探测期累积：{ 'sf': { valid: 2, total: 3 }, ... }
```

### 2.3 常量定义

```javascript
const DISCOVERY_ROUNDS = 3;       // 探测轮次
const DISABLE_THRESHOLD = 3;      // 连续失败 N 次后禁用
```

### 2.4 方法清单

```javascript
const ALL_FPS_METHODS = [
  'sf-clear', 'sf', 'sf-full', 'framestats',
  'totalframes', 'stats', 'window', 'activity', 'gpu-counter'
];
```

### 2.5 优先级（保持不变）

```javascript
const PRIORITY_ORDER = [
  'sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes',
  'stats', 'window', 'activity', 'gpu-counter',
];
```

---

## 三、详细修改

### 3.1 文件：`backend/adb-collector.js`

#### 修改点 1：构造函数（constructor）新增状态变量初始化

**位置**：`constructor()` 内部，约第 26 行后

```javascript
// === FPS 方法自适应选择 ===
this._fpsDiscoveryPhase = true;      // 探测阶段标记
this._fpsDiscoveryRound = 0;         // 探测轮次计数
this._fpsMethodStates = {};          // 每个方法状态：'unknown'|'active'|'disabled'
this._fpsMethodFailCounts = {};      // 每个方法连续失败次数
this._fpsDiscoveryResults = {};      // 探测期结果累积
```

#### 修改点 2：`_initFPSMethodStates()` 新方法

**位置**：在 `_detectUnityGame` 后面新增

初始化所有方法状态为 `unknown`，并设置基于设备能力的硬性排除：

```javascript
_initFPSMethodStates() {
  const allMethods = ['sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes', 'stats', 'window', 'activity', 'gpu-counter'];
  
  // 全部重置为 unknown
  for (const m of allMethods) {
    this._fpsMethodStates[m] = 'unknown';
    this._fpsMethodFailCounts[m] = 0;
  }

  // 硬性排除：无 root 时 gpu-counter 直接禁用
  if (!this._deviceCapabilities?.deviceRooted) {
    this._fpsMethodStates['gpu-counter'] = 'disabled';
  }

  this._fpsDiscoveryPhase = true;
  this._fpsDiscoveryRound = 0;
  this._fpsDiscoveryResults = {};

  console.log('[FPS方法发现] 初始化，进入探测阶段');
}
```

#### 修改点 3：`_runDiscoveryRound()` 新方法

**位置**：在 `_initFPSMethodStates` 后面新增

探测阶段专用：并行运行所有 `unknown` 方法，记录结果。

```javascript
async _runDiscoveryRound() {
  this._fpsDiscoveryRound++;
  console.log(`[FPS方法发现] 探测轮次 ${this._fpsDiscoveryRound}/${DISCOVERY_ROUNDS}`);

  // 方法名 → 函数映射
  const methodMap = {
    'sf-clear': () => this._collectFPSFromSurfaceFlingerClear(),
    'sf':       () => this._collectFPSFromSurfaceFlinger(),
    'sf-full':  () => this._collectFPSFromSurfaceFlingerFull(),
    'framestats': () => this._collectFPSFromGfxInfoFramestats(),
    'totalframes': () => this._collectFPSFromTotalFrames(),
    'stats':    () => this._collectFPSFromGfxInfoStats(),
    'window':   () => this._collectFPSFromDumpsysWindow(),
    'activity': () => this._collectFPSFromActivity(),
    'gpu-counter': () => this._collectFPSFromGPUCounter(),
  };

  // 只运行状态为 unknown 的方法
  const unknownMethods = Object.keys(methodMap).filter(
    m => this._fpsMethodStates[m] === 'unknown'
  );

  if (unknownMethods.length === 0) {
    // 所有方法都已确定状态，提前结束探测
    this._fpsDiscoveryPhase = false;
    console.log('[FPS方法发现] 所有方法状态已确定，提前结束探测');
    return this._collectFPSNormal();
  }

  // 并行执行所有 unknown 方法
  const promises = unknownMethods.map(async (name) => {
    try {
      const result = await methodMap[name]();
      return { name, result };
    } catch {
      return { name, result: null };
    }
  });

  const results = await Promise.all(promises);

  // 记录本轮结果
  for (const { name, result } of results) {
    if (!this._fpsDiscoveryResults[name]) {
      this._fpsDiscoveryResults[name] = { valid: 0, total: 0 };
    }
    this._fpsDiscoveryResults[name].total++;
    if (result && result.fps > 0 && result.fps <= 120) {
      this._fpsDiscoveryResults[name].valid++;
    }
  }

  // 判断探测是否结束
  if (this._fpsDiscoveryRound >= DISCOVERY_ROUNDS) {
    this._finalizeDiscovery();
    this._fpsDiscoveryPhase = false;
  }

  // 探测阶段也要返回最佳结果
  return this._pickBestFromDiscovery(results);
}
```

#### 修改点 4：`_finalizeDiscovery()` 新方法

**位置**：在 `_runDiscoveryRound` 后面新增

探测结束后，根据累积结果标记每个方法为 `active` 或 `disabled`。

```javascript
_finalizeDiscovery() {
  const activeCount = { active: 0, disabled: 0 };

  for (const [name, stats] of Object.entries(this._fpsDiscoveryResults)) {
    if (stats.valid > 0) {
      this._fpsMethodStates[name] = 'active';
      activeCount.active++;
    } else {
      this._fpsMethodStates[name] = 'disabled';
      activeCount.disabled++;
    }
  }

  // 对未在探测中运行的方法（如 gpu-counter 被硬排除），保持 disabled
  for (const [name, state] of Object.entries(this._fpsMethodStates)) {
    if (state === 'unknown') {
      this._fpsMethodStates[name] = 'disabled';
      activeCount.disabled++;
    }
  }

  console.log(`[FPS方法发现] 探测完成 → active=${activeCount.active}, disabled=${activeCount.disabled}`);
  console.log(`[FPS方法发现] active: ${Object.entries(this._fpsMethodStates).filter(([,s]) => s === 'active').map(([n]) => n).join(', ') || '(无)'}`);
}
```

#### 修改点 5：`_pickBestFromDiscovery()` 新方法

**位置**：在 `_finalizeDiscovery` 后面新增

从探测结果中按优先级取最佳值。

```javascript
_pickBestFromDiscovery(results) {
  const valid = results
    .filter(r => r.result && r.result.fps > 0 && r.result.fps <= 120)
    .map(r => ({ ...r.result, _fpsMethod: r.name }));

  for (const p of PRIORITY_ORDER) {
    const match = valid.find(v => v._fpsMethod === p);
    if (match) return match;
  }

  return null;
}
```

#### 修改点 6：`_collectFPSNormal()` 新方法

**位置**：在 `_pickBestFromDiscovery` 后面新增

稳定阶段：只调用 `active` 方法，按优先级分组并行。

```javascript
async _collectFPSNormal() {
  const activeMethods = Object.entries(this._fpsMethodStates)
    .filter(([, state]) => state === 'active')
    .map(([name]) => name);

  if (activeMethods.length === 0) {
    console.log('[FPS] 无可用方法，返回空值');
    return null;
  }

  const methodMap = {
    'sf-clear': () => this._collectFPSFromSurfaceFlingerClear(),
    'sf':       () => this._collectFPSFromSurfaceFlinger(),
    'sf-full':  () => this._collectFPSFromSurfaceFlingerFull(),
    'framestats': () => this._collectFPSFromGfxInfoFramestats(),
    'totalframes': () => this._collectFPSFromTotalFrames(),
    'stats':    () => this._collectFPSFromGfxInfoStats(),
    'window':   () => this._collectFPSFromDumpsysWindow(),
    'activity': () => this._collectFPSFromActivity(),
    'gpu-counter': () => this._collectFPSFromGPUCounter(),
  };

  // 按优先级排列 active 方法
  const sortedActive = PRIORITY_ORDER.filter(m => activeMethods.includes(m));

  const promises = sortedActive.map(async (name) => {
    try {
      const result = await methodMap[name]();
      return { name, result };
    } catch {
      return { name, result: null };
    }
  });

  const results = await Promise.all(promises);

  // 更新失败计数
  for (const { name, result } of results) {
    if (result && result.fps > 0 && result.fps <= 120) {
      this._fpsMethodFailCounts[name] = 0;
    } else {
      this._fpsMethodFailCounts[name] = (this._fpsMethodFailCounts[name] || 0) + 1;
      // 连续失败超过阈值 → 禁用
      if (this._fpsMethodFailCounts[name] >= DISABLE_THRESHOLD) {
        this._fpsMethodStates[name] = 'disabled';
        console.log(`[FPS动态降级] ${name} 连续${DISABLE_THRESHOLD}次失败，已禁用`);
      }
    }
  }

  // 按优先级取最佳结果
  for (const p of PRIORITY_ORDER) {
    const match = results.find(r => r.name === p && r.result && r.result.fps > 0);
    if (match) return { ...match.result, _fpsMethod: match.name };
  }

  return null;
}
```

#### 修改点 7：重写 `_collectFPS` 主方法

**位置**：替换现有的 `_collectFPS`（约第 217-333 行）

```javascript
async _collectFPS() {
  this._collectCount++;

  // 前 5 次采集时检测是否为 Unity 游戏
  if (!this._isUnityGame && this._collectCount <= 5) {
    this._isUnityGame = await this._detectUnityGame();
  }

  try {
    let best;

    if (this._fpsDiscoveryPhase) {
      // === 探测阶段：运行所有方法 ===
      best = await this._runDiscoveryRound();
    } else {
      // === 稳定阶段：仅运行 active 方法 ===
      best = await this._collectFPSNormal();
    }

    // 找到了有效结果
    if (best) {
      this._lastFpsValue = best;
      this._fpsNullCount = 0;
    }

    // 所有方法都返回 null/fps=0，使用缓存兜底（最多 3 次）
    if (!best) {
      this._fpsNullCount++;
      if (this._lastFpsValue && this._fpsNullCount <= 3) {
        return { ...this._lastFpsValue, _fpsMethod: 'cached' };
      }

      // 诊断日志（每 20 次输出一次）
      if (this._collectCount % 20 === 1) {
        const activeList = Object.entries(this._fpsMethodStates)
          .filter(([, s]) => s === 'active').map(([n]) => n).join(',');
        const disabledList = Object.entries(this._fpsMethodStates)
          .filter(([, s]) => s === 'disabled').map(([n]) => n).join(',');
        console.log(`[FPS诊断 #${this._collectCount}] 无数据 | nullCount=${this._fpsNullCount} | active=[${activeList}] | disabled=[${disabledList}]`);
      }

      return { fps: 0, avgFrameTime: 0, maxFrameTime: 0, totalFrames: 0, jankFrames: 0, jankRate: 0, percentile95: 0, percentile99: 0, _fpsMethod: 'none' };
    }

    return best;
  } catch {
    this._fpsNullCount++;
    if (this._lastFpsValue && this._fpsNullCount <= 3) {
      return { ...this._lastFpsValue, _fpsMethod: 'cached' };
    }
    return { fps: 0, avgFrameTime: 0, maxFrameTime: 0, totalFrames: 0, jankFrames: 0, jankRate: 0, percentile95: 0, percentile99: 0, _fpsMethod: 'none' };
  }
}
```

#### 修改点 8：`startCollecting` 加入初始化调用

**位置**：在 `startCollecting` 方法中，约第 1606 行 `this._collectDeviceCapabilities();` 之后

```javascript
// 启动 FPS 方法发现
this._initFPSMethodStates();
```

#### 修改点 9：`stopCollecting` 重置状态

**位置**：在 `stopCollecting` 方法中，约第 1632 行，已有重置逻辑处追加

在现有重置代码中追加：

```javascript
// 重置 FPS 方法自适应选择状态
this._fpsDiscoveryPhase = true;
this._fpsDiscoveryRound = 0;
this._fpsMethodStates = {};
this._fpsMethodFailCounts = {};
this._fpsDiscoveryResults = {};
```

#### 修改点 10：移除 `_gfxinfoUseless` 和 `_gfxinfoFailCount`

**位置**：构造函数、`stopCollecting`、`_collectFPS` 旧代码

**说明**：这些变量被更细粒度的 `_fpsMethodStates` 替代，但由于历史兼容（其他文件可能引用），保留变量但不再使用。`_gfxinfoUseless` 和 `_gfxinfoFailCount` 的初始化/重置代码保留但不再有逻辑作用。

> 实际上，grep 确认这两个变量只在 `adb-collector.js` 内部使用，可以安全删除。

---

## 四、修改汇总

| 序号 | 文件 | 修改类型 | 描述 |
|------|------|---------|------|
| 1 | `adb-collector.js` constructor | 新增 4 行 | 初始化 `_fpsDiscoveryPhase` 等状态变量 |
| 2 | `adb-collector.js` | 新增 ~25 行 | `_initFPSMethodStates()` 方法 |
| 3 | `adb-collector.js` | 新增 ~50 行 | `_runDiscoveryRound()` 方法 |
| 4 | `adb-collector.js` | 新增 ~25 行 | `_finalizeDiscovery()` 方法 |
| 5 | `adb-collector.js` | 新增 ~15 行 | `_pickBestFromDiscovery()` 方法 |
| 6 | `adb-collector.js` | 新增 ~60 行 | `_collectFPSNormal()` 方法 |
| 7 | `adb-collector.js` `_collectFPS` | 重写 ~50 行 | 替换为探测/稳定两阶段 |
| 8 | `adb-collector.js` `startCollecting` | 新增 1 行 | 调用 `_initFPSMethodStates()` |
| 9 | `adb-collector.js` `stopCollecting` | 新增 5 行 | 重置方法选择状态 |
| 10 | `adb-collector.js` constructor/stop | 删除 ~4 行 | 移除 `_gfxinfoUseless`/`_gfxinfoFailCount` |

**预估净增代码量**：约 +180 行（新增方法） - 约 120 行（简化旧 `_collectFPS`）= 净增 ~60 行

---

## 五、假设与决策

1. **探测轮次**：设为 3 次。太少可能误判，太多浪费启动时间。3 次约需 3-5 秒（取决于 ADB 响应速度）
2. **有效性判定**：`fps > 0 && fps <= 120` 即为有效。不引入跨方法交叉验证（避免过度复杂）
3. **降级阈值**：`active` 方法连续 3 次失败后禁用。与探测轮次一致，保持逻辑统一
4. **`sf-clear` 的依赖**：`sf-clear` 需要 `sf` 方法先找到 `_lastSfSurface`。在探测阶段，`sf` 和 `sf-clear` 同时运行，`sf-clear` 第一轮可能因无 `_lastSfSurface` 而失败，但在后续轮次中 `sf` 成功后会缓存 surface 名
5. **`gpu-counter` 硬排除**：无 root 的设备直接标记为 `disabled`，不参与探测

---

## 六、验证步骤

1. **启动监控**：`startCollecting` 后，观察控制台日志，确认输出了探测阶段日志
2. **探测日志**：检查 `[FPS方法发现] 探测轮次 1/3` 等日志，确认方法在探测
3. **探测完成**：检查 `[FPS方法发现] 探测完成 → active=X, disabled=Y` 日志
4. **稳定阶段**：探测结束后，确认只调用 `active` 方法（不再有 `disabled` 方法的 ADB 调用）
5. **动态降级**：断开设备连接，确认 `active` 方法连续失败后降为 `disabled`
6. **重新监控**：`stopCollecting` 后再 `startCollecting`，确认重新进入探测阶段
7. **数据正确性**：对比优化前后的 FPS 采集值，确保数据一致性