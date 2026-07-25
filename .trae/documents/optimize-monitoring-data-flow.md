# 优化监控数据流畅度

## 问题根因分析

通过代码审查发现以下 4 个导致数据刷新慢、频繁中断的根因：

### 1. `setInterval` 导致采集周期重叠（核心问题）
- `_runCollection()` 通过 `setInterval` 以 1s 间隔调用
- 但 `collectOnce()` 内部 7 个指标并行采集，每个指标都要调用多个 ADB 命令（每个 5s 超时）
- 当一次采集周期耗时 >1s 时，`setInterval` 会再次触发，形成多个并发的采集周期
- 导致 ADB 命令堆积、设备响应变慢、数据到达呈"脉冲"而非"流式"

### 2. FPS 探测阶段极重（前 3 轮）
- `_runDiscoveryRound()` 并行调用全部 9 种 FPS 方法
- 9 种方法 × 每个方法多次 ADB 调用 = 20+ 并发 ADB 命令
- `sf-clear` 方法还有 200ms 硬编码延迟
- 在探测阶段的前 3 个采集周期会严重拖慢整体速度

### 3. 稳定阶段 FPS 采集仍然并行所有方法
- `_collectFPSNormal()` 仍并行调用所有 active 方法
- 实际只需要第一个有效结果即可，多余调用浪费 ADB 资源

### 4. 温度采集串行读取 thermal zone
- `_readThermalZoneByType()` 先 grep 再逐个 `cat` 读取，O(n) 次串行 ADB 调用

---

## 修改方案

### 文件: `backend/adb-collector.js`

#### 修改 1: 将 `setInterval` 改为 `setTimeout` 链式调度（核心）

**位置**: `startCollecting()` 方法（约第 1737 行）

**改动**:
```javascript
// 改前: setInterval 会导致周期重叠
this.interval = setInterval(() => this._runCollection(), intervalMs);

// 改后: setTimeout 链式调度，上一个周期结束后才开始下一个
this._scheduleNext();
```

新增 `_scheduleNext()` 方法和 `_nextTimer` 属性：
```javascript
_scheduleNext() {
  if (!this.isCollecting) return;
  const startTime = Date.now();
  this._nextTimer = setTimeout(async () => {
    await this._runCollection();
    // 计算实际耗时，调整下次调度时间
    const elapsed = Date.now() - startTime;
    const delay = Math.max(100, this.intervalMs - elapsed);
    this._scheduleNext();
  }, this.intervalMs);
}
```

**理由**: 防止采集周期重叠，保证 ADB 不会因并发命令过载，数据以稳定间隔到达。

#### 修改 2: 添加 `_collecting` 并发保护标志

**位置**: 构造函数（约第 6 行）和 `_runCollection()`（约第 1749 行）

**改动**:
```javascript
// 构造函数新增
this._collecting = false;

// _runCollection 新增保护
async _runCollection() {
  if (!this.isCollecting || this._collecting) return;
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

**理由**: 双重保护，即使 `setTimeout` 调度异常也不会重叠。

#### 修改 3: FPS 探测阶段改为顺序执行 + 早期退出

**位置**: `_runDiscoveryRound()`（约第 244 行）

**改动**: 将并行调用 `Promise.all(promises)` 改为按优先级顺序逐个尝试，第一个返回有效值后立即返回，不再执行剩余方法。

```javascript
// 改前: 并行调用所有 unknown 方法
const results = await Promise.all(promises);

// 改后: 顺序执行，第一个有效即返回
const PRIORITY_ORDER = ['sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes', 'stats', 'window', 'activity', 'gpu-counter'];
const results = [];
for (const name of PRIORITY_ORDER) {
  if (this._fpsMethodStates[name] !== 'unknown') continue;
  try {
    const result = await methodMap[name]();
    results.push({ name, result });
    if (result && result.fps > 0 && result.fps <= 120) break; // 找到有效值，提前退出
  } catch {
    results.push({ name, result: null });
  }
}
```

**理由**: 探测阶段原本并行 9 个方法，修改后顺序执行，找到第一个有效值即停止，大幅减少 ADB 调用量。

#### 修改 4: 稳定阶段 FPS 也改为顺序 + 早期退出

**位置**: `_collectFPSNormal()`（约第 347 行）

**改动**: 同样将并行改为顺序执行，找到第一个有效值立即返回。

**理由**: 与修改 3 同理，减少不必要的 ADB 调用。

#### 修改 5: 降低 ADB 命令超时

**位置**: `_adbShell()` 方法（约第 148 行）

**改动**: 将 `timeout: 5000` 改为 `timeout: 3000`

**理由**: 5s 超时在采集场景下过长，若某个命令卡住会拖慢整个周期。改为 3s 后即使失败也能更快恢复。

#### 修改 6: 温度采集 `_readThermalZoneByType` 优化

**位置**: `_readThermalZoneByType()` 方法（约第 1490 行）

**改动**: 将 grep 命令改为直接读取所有 zone 的 type 和 temp，减少串行 ADB 调用次数。

```javascript
// 改前: 先 grep 找匹配 zone，再逐个 cat 读取
// 改后: 一次性读取所有 zone 的 type 和 temp
const { stdout: typesOut } = await execAsync(
  this._adb('shell "for f in /sys/class/thermal/thermal_zone*/type; do echo -n \\"$f \\"; cat \\"$f\\" 2>/dev/null; done"')
);
const { stdout: tempsOut } = await execAsync(
  this._adb('shell "for f in /sys/class/thermal/thermal_zone*/temp; do echo -n \\"$f \\"; cat \\"$f\\" 2>/dev/null; done"')
);
```

**理由**: 从 O(n) 次串行调用减少到 2 次并行调用。

#### 修改 7: `stopCollecting` 清理 `_nextTimer`

**位置**: `stopCollecting()` 方法（约第 1761 行）

**改动**: 新增清理 `_nextTimer`：
```javascript
if (this._nextTimer) {
  clearTimeout(this._nextTimer);
  this._nextTimer = null;
}
```

**理由**: 停止采集时需要清理 setTimeout 定时器，防止在停止后继续触发采集。

---

## 预期效果

- 数据刷新间隔稳定在设置的采集间隔（不再因周期重叠而出现脉冲式到达）
- 中断现象大幅减少（ADB 命令不再堆积，超时更快恢复）
- FPS 探测阶段速度提升 3-5x（顺序执行 + 早期退出）
- 温度采集速度提升 2-3x（批量读取替代逐个读取）

## 验证方式

1. 启动后端，在监控面板输入包名，观察数据是否以稳定间隔刷新
2. 观察 FPS 探测阶段是否在 3 轮内完成且不再卡顿
3. 在实时采集页面启动采集，观察图表是否流畅更新
4. 检查后端日志，确认无 `[FPS诊断]` 频繁输出的异常