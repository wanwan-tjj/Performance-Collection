# FPS 稳定性 & GPU 兼容性改进计划

## 1. 问题分析

### 1.1 FPS 不稳定根因
- `_lastFpsMethod` 缓存逻辑有缺陷：当 `total` 方法首次返回 null 后，标记为 `total` 并返回 0。后续如果 `Total frames rendered` 字段不存在（部分游戏的 gfxinfo 输出不包含此字段），`_collectFPSFromTotalFrames()` 返回 null，但 `_lastFpsMethod` 仍为 `total`，导致陷入死循环——每次进入 `total` 分支都返回 null，然后 fallback 到 SF 后才尝试一次。
- 当前代码第 137 行 `totalResult === null` 判断只在 `_lastFpsMethod === null` 时生效，之后不会再触发。
- SurfaceFlinger 的 surface 名称匹配规则过于严格（`includes(packageName) && !includes('Banner')`），部分游戏的 surface 名称不包含包名。

### 1.2 GPU 采集不到根因
- 主流 Android 设备（尤其是国产手机）的 `/sys/class/kgsl/`、`/sys/class/misc/mali0/` 路径需要 root 权限。
- 非 root 设备上，GPU 使用率是最难获取的指标之一。
- 当前所有路径都依赖 sysfs 文件读取，没有使用 dumpsys 或 SurfaceFlinger 等非 root 方式。

### 1.3 权限问题
- `dumpsys` 系列命令：**不需要 root**，始终可用
- `SurfaceFlinger --latency`：**不需要 root**
- `/sys/class/kgsl/*`：高通设备上**通常需要 root**
- `/sys/class/misc/mali0/*`：Mali 设备上**通常需要 root**
- `/sys/kernel/debug/*`：**需要 root**

---

## 2. 改进方案

### 2.1 FPS 采集重构

**文件**: `backend/adb-collector.js`

**策略**: 改为"全量尝试 + 最优选择"模式，每次采集都尝试所有可用方法，选最优结果，不再依赖方法缓存。

**新增方法4**: `_collectFPSFromGfxInfoStats`
- 解析 `dumpsys gfxinfo <pkg>` 中的统计摘要区域（非 framestats）
- 提取 `Janky frames`、`Total frames rendered`、`50th percentile` 等字段
- 通过两次采样间的 `Total frames rendered` 差值计算 FPS

**改进方法2 (SurfaceFlinger)**:
- 放宽 surface 匹配：尝试多个 surface（包名匹配 > 可见 surface > 第一个）
- 支持 `dumpsys SurfaceFlinger --list` 在新旧 Android 版本的不同输出格式
- 如果找不到包名匹配的 surface，尝试 `dumpsys window visible-apps` 获取当前前台应用的 surface

**新增方法5**: `_collectFPSFromDumpsysWindow`
- 使用 `dumpsys window` 获取当前前台窗口的帧统计
- 部分设备的 `dumpsys window` 包含 `mFrameStats` 字段

**优化采集主流程**:
```
每次采集:
  1. 并行执行所有 FPS 方法
  2. 收集所有返回值 (fps > 0 的)
  3. 优先选择: SurfaceFlinger (帧时间最精确) > gfxinfo framestats > gfxinfo total frames > dumpsys window
  4. 如果都不行，返回 0
```

### 2.2 GPU 采集重构

**文件**: `backend/adb-collector.js`

**核心思路**: 区分 root 和非 root 路径，非 root 路径优先。

**新增非 root 方式**:
- `dumpsys SurfaceFlinger`：解析 GPU 合成时间占比，估算 GPU 负载
- `dumpsys gfxinfo <pkg>`：部分设备在此输出中包含 GPU 相关信息
- GPU 频率：通过 `dumpsys hardware_properties` 获取（部分设备）

**新增 root 路径**（尝试但不强制）:
- 高通: `/sys/class/kgsl/kgsl-3d0/gpu_busy_percentage`、`/sys/class/kgsl/kgsl-3d0/gpu_available_frequencies`
- 联发科: `/sys/class/devfreq/13000000.mali/load`、`/sys/class/devfreq/mtk-dvfsrc-devfreq/load`
- 海思 Kirin: `/sys/class/devfreq/ff300000.gpu/load`、`/sys/class/devfreq/e82c0000.gpu/load`
- 三星 Exynos: `/sys/class/devfreq/11800000.gpu/load`

**GPU 使用率估算**（兜底方案）:
- 当所有 sysfs 路径都失败时，使用帧时间和 CPU 负载估算 GPU 负载
- 如果帧时间 > 16.67ms 且 CPU 使用率不高，说明 GPU 可能是瓶颈
- 公式：`gpuUsage ≈ max(0, (frameTime - 16.67) / frameTime * 100)` 粗略估算

**采集流程**:
```
每次采集:
  1. 尝试读取 sysfs (root 路径)
  2. 如果失败，尝试 dumpsys SurfaceFlinger
  3. 如果失败，尝试 dumpsys gfxinfo
  4. 如果失败，使用帧时间估算（标记为 estimated）
```

### 2.3 设备信息采集增强

**文件**: `backend/adb-collector.js`

**新增方法**: `_collectDeviceCapabilities()`
- 检测设备 GPU 型号 (`dumpsys SurfaceFlinger` / `getprop ro.hardware`)
- 检测 root 状态 (`adb shell su -c 'id' 2>/dev/null`)
- 检测可用的 sysfs 路径
- 启动时执行一次，后续采集方法根据设备能力选择策略

### 2.4 数据上报增强

**文件**: `backend/adb-collector.js`

在 `collectOnce()` 返回的数据中增加 `_meta` 字段：
```json
{
  "_meta": {
    "fpsMethod": "surfaceflinger" | "totalframes" | "framestats" | "window" | "none",
    "gpuMethod": "sysfs" | "surfaceflinger" | "gfxinfo" | "estimated" | "none",
    "deviceRooted": true | false,
    "gpuVendor": "Qualcomm Adreno" | "ARM Mali" | ...
  }
}
```

前端可用此数据在 UI 上标注数据来源/精度。

---

## 3. 具体改动清单

### 3.1 `backend/adb-collector.js`

| 改动 | 说明 |
|------|------|
| 重写 `_collectFPS()` | 并行调用所有方法，选最优结果 |
| 新增 `_collectFPSFromGfxInfoStats()` | 解析 gfxinfo 统计摘要区域 |
| 新增 `_collectFPSFromDumpsysWindow()` | 解析 dumpsys window 帧统计 |
| 改进 `_collectFPSFromSurfaceFlinger()` | 多 surface 匹配，兼容新旧 Android |
| 改进 `_collectFPSFromTotalFrames()` | 增加更多匹配模式，处理边界情况 |
| 重写 `_collectGPU()` | 区分 root/非 root，增加 dumpsys 方式，增加估算兜底 |
| 新增 `_collectGPUFromSurfaceFlinger()` | 从 SF 合成信息估算 GPU 负载 |
| 新增 `_estimateGPUFromFrameTime()` | 帧时间兜底估算 |
| 新增 `_collectDeviceCapabilities()` | 设备能力检测 |
| 改进 `_findGPUDevfreqLoad()` | 增加更多关键词和设备名 |
| 改进 `startCollecting()` | 启动时调用设备能力检测 |
| 改进 `collectOnce()` | 返回数据增加 `_meta` 字段 |
| 删除 `_lastFpsMethod` 相关逻辑 | 不再需要方法缓存 |

### 3.2 前端（可选，后续迭代）

| 文件 | 改动 |
|------|------|
| `Dashboard.jsx` | 如果 `_meta.gpuMethod === 'estimated'` 显示估算标记 |
| `LiveMonitor.jsx` | 同上 |

---

## 4. 主流游戏兼容性矩阵

| 引擎 | 代表游戏 | FPS 方法 | GPU 方法 |
|------|---------|----------|----------|
| Unity | 原神、王者荣耀、光遇 | SurfaceFlinger / gfxinfo total | dumpsys SF / 估算 |
| Unreal Engine | 和平精英、PUBG Mobile | SurfaceFlinger / gfxinfo total | dumpsys SF / 估算 |
| Cocos2d-x | 梦幻西游、阴阳师 | gfxinfo framestats / total | dumpsys SF / 估算 |
| 自研引擎 | 崩坏:星穹铁道 | SurfaceFlinger | dumpsys SF / 估算 |

---

## 5. 验证步骤

1. 重启后端服务
2. 打开光遇测试 FPS 稳定性（观察是否连续有数据）
3. 检查 GPU 是否有数据（或估算标记）
4. 用其他游戏（如有）验证兼容性
5. 查看后端日志确认采集方法选择