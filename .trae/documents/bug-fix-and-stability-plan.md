# 全面稳定性修复计划

## 摘要

经过对项目全部源代码的逐文件审查，发现 **10 个关键/高优先级问题和 6 个中低优先级问题**。涉及后端健壮性、前端错误处理、脚本 bug 和潜在运行时崩溃。本计划按优先级排序，逐一修复。

---

## 问题清单与修复方案

### CRITICAL（P0 - 不修复则核心功能不可用）

#### 1. setup.bat 版本检测逻辑错误

**文件**: `setup.bat` L41-L42  
**问题**: `NODE_MAJOR` 变量被两次赋值，第二次覆盖为 minor 版本号，导致版本检查无效。  
**修复**:
```batch
for /f "tokens=1 delims=v." %%a in ("%NODE_VER%") do set NODE_MAJOR=%%a
```
将第二行改为 `NODE_MINOR`（如果不需要则删除第二行）。

#### 2. setup.bat 延迟变量展开缺失

**文件**: `setup.bat` L84  
**问题**: `!ADB_VER!` 使用了延迟展开语法，但脚本未启用 `setlocal enabledelayedexpansion`，导致输出 `!ADB_VER!` 字面量。  
**修复**: 改为 `%ADB_VER%` 或在脚本开头添加 `setlocal enabledelayedexpansion`。

#### 3. 后端采集/监控启动未检查返回值

**文件**: `backend/server.js` L82-L86, L95-L112  
**问题**: `collector.startCollecting()` 在已采集时返回 `false`，但 API 端点未检查该返回值，导致前端认为已启动但实际未采集数据。  
**修复**: 检查 `startCollecting` 返回值，若为 `false` 则返回 `{ error: '已有采集/监控任务在运行，请先停止' }`。

---

### HIGH（P1 - 特定场景下会崩溃或数据丢失）

#### 4. DataCharts.jsx 数据为空时崩溃

**文件**: `frontend/src/components/DataCharts.jsx` L39  
**问题**: `setSessionData(data.map(...))` — 当 API 返回错误时 `data` 可能为 `null` 或非数组，`.map` 调用会抛出异常。  
**修复**: 在 `loadSessionData` 中增加 `Array.isArray(data) ? data.map(...) : []` 判断。

#### 5. ReportGenerator.jsx 导出未检查响应状态

**文件**: `frontend/src/components/ReportGenerator.jsx` L43-49  
**问题**: `exportFile` 函数未检查 `res.ok`，若服务端返回 404/500，`res.blob()` 会返回错误 HTML 而非文件，下载后无法打开。  
**修复**: 添加 `if (!res.ok) throw new Error('导出失败')` 检查。

#### 6. report-generator.js generateExcel 未处理 null summary

**文件**: `backend/utils/report-generator.js` L97-130  
**问题**: `getSessionSummary` 可能在数据为空时返回 `null`，但 `generateExcel` 在第 102 行直接使用 `summary`（如 `summary.duration`），导致 `TypeError`。  
**修复**: 在 L102 后增加 `if (!summary) throw new Error('会话数据为空，无法生成报告')`。

#### 7. 前端所有 API 调用缺少 res.ok 检查

**涉及文件**: 
- `App.jsx` L33-34（checkADB）
- `Dashboard.jsx` L85-93, L105-113（loadDevices, startMonitor）
- `LiveMonitor.jsx` L167-175, L189-209（loadDevices, startCollection）
- `DataCharts.jsx` L19-28, L30-43（loadSessions, loadSessionData）
- `ReportGenerator.jsx` L18-27, L29-37, L39-53（loadSessions, loadSummary, exportFile）
- `DeviceManager.jsx` L17-26, L33-53, L56-67, L69-78

**问题**: 所有 `fetch` 调用均未检查 `res.ok`。当服务端返回非 200 状态码时，`res.json()` 可能解析失败，空 catch 块吞掉错误，用户无感知。  
**修复**: 为每个 fetch 调用添加 `if (!res.ok) throw new Error(...)` 检查，并确保 catch 块至少设置一个用户可见的错误状态。

---

### MEDIUM（P2 - 影响体验但不阻塞核心功能）

#### 8. ADB 采集器 grep 命令兼容性

**文件**: `backend/adb-collector.js` L183-186, L195-196  
**问题**: `top -n 1 | grep` 和 `dumpsys cpuinfo | grep` 依赖 Android 设备上的 `grep` 命令。部分定制 ROM（尤其是阉割版）可能没有 `grep`。  
**修复**: 使用 Android 内置的 `busybox grep` 或改用 `dumpsys cpuinfo` 的输出直接解析（不依赖 grep），或直接使用 `dumpsys cpuinfo <package>` 命令。

#### 9. 网络延迟采集阻塞采集循环

**文件**: `backend/adb-collector.js` L378-417  
**问题**: `_collectNetwork` 每次采集都执行 3 次 ping（到 2 个目标 = 6 次），每次超时 2 秒。最坏情况下耗时 12 秒，远超大多数采集间隔（500ms-5000ms），导致数据点间隔不均匀。  
**修复**: 
- 降低 ping 次数为 1 次，超时改为 1 秒
- 或改为每 N 次采集才执行一次网络检测（如每 5 次）

#### 10. 前端错误处理不完整

**涉及文件**: 多处  
**问题**: 多个 catch 块为空或仅静默处理，用户无法得知操作失败。  
**修复**: 为 `DataCharts.jsx`、`Dashboard.jsx`、`DeviceManager.jsx` 中的 catch 块添加错误状态提示。

---

### LOW（P3 - 代码质量改进）

#### 11. 未使用的函数参数

**文件**: `backend/utils/report-generator.js` L97, L173  
**问题**: `generateExcel(sessionId, filePath)` 和 `generatePDF(sessionId, filePath)` 的 `filePath` 参数从未使用。  
**修复**: 移除 `filePath` 参数。

#### 12. _getCoreUsage 含义不准确

**文件**: `backend/adb-collector.js` L213-234  
**问题**: `_getCoreUsage` 读取 `/proc/stat` 获取系统整体 CPU 使用率，而非目标进程的 CPU 使用率。在 `_collectCPU` 中返回的 `cores` 字段展示的是系统级别数据，可能误导用户。  
**修复**: 在返回的 `cores` 字段中添加说明，或改为只采集目标进程 CPU。

#### 13. Dashboard 监控按钮与采集状态交互

**文件**: `frontend/src/components/Dashboard.jsx` L178  
**问题**: 当从 LiveMonitor 页面开始采集后回到 Dashboard，监控按钮被隐藏（因为 `isCollecting` 为 true），但 Dashboard 显示的是采集数据而非监控数据。这可能让用户困惑。  
**修复**: 在按钮区域增加提示文字说明"采集进行中，数据来自实时采集页面"。

#### 14. adb-collector.js 采集状态重置不完整

**文件**: `backend/adb-collector.js` L489-499  
**问题**: `stopCollecting` 方法重置 `isCollecting`、`interval`、`_stopTimer`，但没有重置 `packageName`。如果后续使用空 packageName 调用 `startCollecting`，可能使用旧值。  
**修复**: 在 `stopCollecting` 中重置 `this.packageName = ''`。

#### 15. generateExcel 颜色格式

**文件**: `backend/utils/report-generator.js` L133, L151  
**问题**: `{ argb: 'FF1A1A2E' }` — 这个是 ARGB 格式（Alpha + RGB），但 ExcelJS 在某些版本中可能期望 RGBA 或其他格式。验证当前版本兼容性。  
**修复**: 确认 ExcelJS 4.4.0 支持 argb 格式，必要时改为标准格式。

#### 16. 前端硬编码 API 地址

**涉及文件**: 所有前端组件  
**问题**: 所有 API 调用使用相对路径 `/api/...`，依赖 Vite 代理。在生产部署时，如果 API 和前端不在同一域名下，需要修改。  
**修复**: 创建 `src/api.js` 统一管理 API 基础路径，使用环境变量或配置。

---

## 执行顺序

1. 先修复 CRITICAL 问题（3 项）
2. 再修复 HIGH 问题（4 项）
3. 然后修复 MEDIUM 问题（3 项）
4. 最后处理 LOW 问题（6 项）