# 修复监控数据中断 & 只采集到温度的问题

## 概述

监控模式下，采集间隔 1 秒，但 `_collectFPS()` 单次执行耗时 5-12 秒（分层串行 ADB 调用），导致 `setInterval` 堆积大量并发 `_runCollection()` 调用，ADB daemon 被压垮，最终只有温度（最快完成的采集方法）能返回数据，其余指标全部归零或中断。

---

## 根因分析

### 根因 1（主要）：`_runCollection()` 无并发保护

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js) 第 1620-1630 行

```js
async _runCollection() {
    if (!this.isCollecting) return;
    try {
      const data = await this.collectOnce();
      if (this.dataCallback) {
        this.dataCallback(data);
      }
    } catch (err) {
      console.error('采集错误:', err.message);
    }
}
```

**问题链条**：
1. `setInterval` 每 1 秒触发一次 `_runCollection()`
2. `_collectFPS()` 执行需要 5-12 秒（分层串行：Tier1 → sf-full → Tier2 → Tier3）
3. 第 1 次调用还未完成，第 2、3、4... 次调用已开始 → 堆积 N 个并发 `collectOnce()`
4. 每个并发调用都向 ADB daemon 发送命令，daemon 串行处理 → 命令队列爆炸
5. 后续命令因超时（`_execAdb` 8 秒）或队列过长而失败
6. 只有 `_collectTemperature()`（最快：几个 thermal_zone 读 + `dumpsys battery`）能在队列中抢先完成

**数据流验证**：
```
时间轴 (1s 间隔):
  0s: collectOnce#1 开始 → _collectFPS() 耗时 8s
  1s: collectOnce#2 开始 → 又发一批 ADB 命令
  2s: collectOnce#3 开始 → 又发一批 ADB 命令
  ...
  5s: ADB daemon 命令队列 > 20 个待处理
  8s: _collectFPS#1 超时返回 null → 但队列已满，其他方法也开始超时
  结果: 只有温度（2-3 个快速命令）能稳定返回
```

### 根因 2（主要）：`_collectFPS()` 分层串行导致单次耗时过长

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js) 第 217-333 行

三个 Tier 是**串行**的，每个 Tier 内部并行但 Tier 之间等待：
- Tier 1: sf-clear + sf → 2-3 秒（含 200ms 延迟）
- sf-full: 每 2 次执行一次 → 2-3 秒
- Tier 2: framestats + totalframes + stats + window → 3-4 秒
- Tier 3: activity + gpu-counter → 2-3 秒

**最坏情况**：一个 `_collectFPS()` 调用耗时 12 秒。

### 根因 3（次要）：多处 `execAsync` 无超时

以下 `execAsync` 调用没有 timeout 参数，如果 ADB daemon 阻塞，这些调用会**永久挂起**：

| 位置 | 方法 | 命令 |
|------|------|------|
| 第 973 行 | `_getSystemCoreUsage()` | `cat /proc/stat` |
| 第 1256 行 | `_collectMemory()` | `dumpsys meminfo` |
| 第 1270 行 | `_collectMemory()` | `cat /proc/meminfo` |
| 第 1345 行 | `_collectTemperature()` | `dumpsys battery` |
| 第 1406 行 | `_collectBattery()` | `dumpsys battery` |
| 第 1438 行 | `_collectNetwork()` | `ping -c 1 -W 1` |
| 第 1369 行 | `_readThermalZoneByType()` | `grep -rl` |
| 第 1386 行 | `_readThermalZoneByType()` | `cat thermal_zone*/temp` |
| 第 1127 行 | `_collectGPU()` | debug 路径 cat |
| 第 1217 行 | `_collectGPU()` | `ls /sys/class/devfreq/` |
| 第 1234 行 | `_collectGPU()` | `cat devfreq/*/load` |

### 根因 4（次要）：重复的 `dumpsys battery` 调用

`_collectTemperature()` 第 1345 行和 `_collectBattery()` 第 1406 行在 `Promise.all` 中**同时**调用 `dumpsys battery`，浪费一次 ADB 往返。

### 根因 5（次要）：`_detectUnityGame()` 与 `_collectFPSFromSurfaceFlinger()` 重复调用

前 5 次采集时，`_detectUnityGame()` 和 `_collectFPSFromSurfaceFlinger()` 都调用 `dumpsys SurfaceFlinger --list`，造成冗余。

---

## 修改方案

### 修改 1：`_runCollection()` — 添加并发保护锁

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js) 第 1620-1630 行

**目的**：防止 `setInterval` 堆积并发调用，同一时间最多只有 1 个 `collectOnce()` 在运行。

```js
// 构造函数中添加:
this._collecting = false;  // 并发保护锁

// _runCollection 替换为:
async _runCollection() {
    if (!this.isCollecting) return;
    if (this._collecting) {
      // 上一次采集还在进行中，跳过本次（避免堆积）
      return;
    }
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
}
```

### 修改 2：`_collectFPS()` — 优化执行速度，减少冗余 ADB 调用

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js) 第 217-333 行

**改动点**：

**2a. 前 5 次采集时，复用 `_detectUnityGame()` 的结果给 `_collectFPSFromSurfaceFlinger()`**

`_detectUnityGame()` 已经调用了 `dumpsys SurfaceFlinger --list`，把结果缓存起来，避免 `_collectFPSFromSurfaceFlinger()` 再调一次。

**2b. 将 sf-full 合并到 Tier 1 并行执行（去掉每 2 次的条件限制）**

```js
// Tier 1: sf-clear + sf + sf-full（3 个并行）
const tier1Names = ['sf-clear', 'sf', 'sf-full'];
const tier1Methods = [
  this._collectFPSFromSurfaceFlingerClear(),
  this._collectFPSFromSurfaceFlinger(),
  this._collectFPSFromSurfaceFlingerFull(),
];
const tier1Results = await Promise.allSettled(tier1Methods);
let best = pickBest(tier1Results, tier1Names);
```

**2c. 将 Tier 2 + Tier 3 合并为一批并行执行（条件允许时）**

```js
// Tier 2: 所有剩余方法并行（gfxinfo + window + activity + gpu-counter）
if (!best && !this._gfxinfoUseless) {
  const tier2Methods = [
    this._collectFPSFromGfxInfoFramestats(),
    this._collectFPSFromTotalFrames(),
    this._collectFPSFromGfxInfoStats(),
    this._collectFPSFromDumpsysWindow(),
    this._collectFPSFromActivity(),
  ];
  // ...
}
```

**2d. 缓存 `_detectUnityGame()` 的 SurfaceFlinger 列表**

在构造函数中添加：
```js
this._cachedSfList = null;  // 缓存 SurfaceFlinger --list 结果
```

修改 `_detectUnityGame()` 将结果存入缓存，修改 `_collectFPSFromSurfaceFlinger()` 优先使用缓存。

### 修改 3：所有 `execAsync` 调用添加超时

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js)

将所有无超时的 `execAsync(...)` 调用统一替换为 `this._execAdb(...)` 或显式添加 `{ timeout: 8000 }`：

| 原调用 | 替换为 |
|--------|--------|
| `execAsync(this._adb('shell cat /proc/stat'))` | `this._execAdb(this._adb('shell cat /proc/stat'), 5000)` |
| `execAsync(this._adb(\`shell dumpsys meminfo ...\`))` | `this._execAdb(this._adb(\`shell dumpsys meminfo ...\`), 10000)` |
| `execAsync(this._adb('shell cat /proc/meminfo'))` | `this._execAdb(this._adb('shell cat /proc/meminfo'), 5000)` |
| `execAsync(this._adb('shell dumpsys battery'))` | `this._execAdb(this._adb('shell dumpsys battery'), 5000)` |
| `execAsync(this._adb(...ping...))` | `this._execAdb(this._adb(...ping...), 5000)` |
| `_readThermalZoneByType` 中的 `execAsync` | 统一替换为 `this._execAdb(..., 5000)` |
| `_collectGPU` 中的 `execAsync` | 统一替换为 `this._execAdb(..., 5000)` |

### 修改 4：消除重复的 `dumpsys battery` 调用

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js)

**方案**：在 `collectOnce()` 中先调用一次 `dumpsys battery`，将结果传给 `_collectTemperature()` 和 `_collectBattery()` 复用。

修改 `collectOnce()` 第 1560-1569 行：

```js
async collectOnce() {
    // 先获取 battery 信息（温度 + 电量共用，避免重复调用）
    let batteryOutput = '';
    try {
      const { stdout } = await this._execAdb(this._adb('shell dumpsys battery'), 5000);
      batteryOutput = stdout;
    } catch {}

    const [fps, cpu, gpu, memory, temperature, battery, network] = await Promise.all([
      this._collectFPS(),
      this._collectCPU(),
      this._collectGPU(),
      this._collectMemory(),
      this._collectTemperature(batteryOutput),
      this._collectBattery(batteryOutput),
      this._collectNetwork(),
    ]);
    // ...
}
```

修改 `_collectTemperature()` 签名，接收可选的 `batteryOutput` 参数，优先使用传入的：
```js
async _collectTemperature(batteryOutput = '') {
    // ...
    // 方式4: battery 温度
    const stdout = batteryOutput || (await this._execAdb(this._adb('shell dumpsys battery'), 5000)).stdout;
    // ...
}
```

同样修改 `_collectBattery()`：
```js
async _collectBattery(batteryOutput = '') {
    try {
      const stdout = batteryOutput || (await this._execAdb(this._adb('shell dumpsys battery'), 5000)).stdout;
      // ...
    }
}
```

### 修改 5：添加诊断日志

**文件**：[adb-collector.js](file:///c:/Users/tang2/Desktop/project/Performance-Collection/backend/adb-collector.js)

在 `_runCollection()` 中添加耗时统计，帮助排查性能瓶颈：

```js
async _runCollection() {
    if (!this.isCollecting) return;
    if (this._collecting) {
      // 每 10 次跳过的采集输出一次警告
      if (this._collectCount > 0 && this._collectCount % 10 === 0) {
        console.log(`[采集诊断] 跳过堆积调用 (collectCount=${this._collectCount})`);
      }
      return;
    }
    this._collecting = true;
    const startTime = Date.now();
    try {
      const data = await this.collectOnce();
      const elapsed = Date.now() - startTime;
      // 每 10 次或耗时超过 3 秒时输出诊断
      if (this._collectCount % 10 === 1 || elapsed > 3000) {
        console.log(`[采集诊断 #${this._collectCount}] 耗时=${elapsed}ms | fpsMethod=${data._meta?.fpsMethod} | gpuMethod=${data._meta?.gpuMethod}`);
      }
      if (this.dataCallback && this.isCollecting) {
        this.dataCallback(data);
      }
    } catch (err) {
      console.error('采集错误:', err.message);
    } finally {
      this._collecting = false;
    }
}
```

---

## 影响范围

| 文件 | 变更类型 | 影响 |
|------|----------|------|
| `backend\adb-collector.js` | 修改 | 并发保护 + 超时 + 去重 + 诊断日志，不影响现有 API 接口 |
| 构造函数 | 新增 `_collecting`、`_cachedSfList` 字段 | 无副作用 |
| `_collectFPS()` | 优化分层策略 | 缩短 50%+ 执行时间 |
| `_collectTemperature()` | 新增参数 | 向后兼容 |
| `_collectBattery()` | 新增参数 | 向后兼容 |
| `collectOnce()` | 新增 battery 预取 | 减少一次 ADB 调用 |

---

## 验证步骤

1. 启动后端：`node backend\server.js`
2. 前端打开监控面板，输入包名，点击开始监控
3. 观察后端控制台日志，确认 `[采集诊断]` 输出耗时 < 3 秒
4. 确认前端 HUD 面板所有指标（FPS、CPU、GPU、内存、温度、电量、延迟）均有数据
5. 确认 `[采集诊断] 跳过堆积调用` 日志出现频率低（正常应极少出现）
6. 运行 1 分钟以上，确认数据持续流畅，不中断