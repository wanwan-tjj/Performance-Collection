# GameScope - 手游性能采集系统

科幻风格的手游性能采集工具，支持 Android（ADB）和 iOS（tidevice）双平台，实时采集游戏运行时的 FPS、CPU、GPU、内存、温度、电量、网络延迟等性能指标，支持数据可视化、报告生成及 PDF/Excel 导出。

## 项目结构

```
Performance Collection/
├── README.md
├── setup.bat                         # 一键环境安装脚本
├── start.bat                         # 一键启动服务脚本
├── stop.bat                          # 一键停止所有服务
├── backend_start.bat                 # 单独启动后端
├── frontend_start.bat                # 单独启动前端
├── backend/                          # Python 后端 (FastAPI + Socket.IO)
│   ├── main.py                       # 服务入口 (API 路由 + WebSocket)
│   ├── requirements.txt              # Python 依赖清单
│   ├── collectors/
│   │   ├── __init__.py
│   │   ├── base.py                   # BaseCollector 抽象基类
│   │   ├── android.py                # Android ADB 采集器
│   │   └── ios.py                    # iOS tidevice 采集器
│   ├── utils/
│   │   ├── __init__.py
│   │   └── report_generator.py       # Excel & PDF 报告生成器
│   └── fonts/
│       └── simhei.ttf                # PDF 中文字体
│
└── frontend/                         # React 前端
    ├── package.json
    ├── vite.config.js                # Vite 开发服务与后端代理
    ├── vitest.config.js              # 前端单元测试配置
    ├── playwright.config.js          # 浏览器 E2E 配置
    ├── e2e/
    │   └── core-flows.spec.js        # mock 后端核心流程测试
    └── src/
        ├── main.jsx                  # 应用入口
        ├── App.jsx                   # 根组件、路由与全局布局
        ├── api.js                    # HTTP 请求封装
        ├── components/               # 页面与展示组件
        ├── context/                  # 跨页面运行时状态
        ├── hooks/                    # 设备、采集、会话与指标逻辑
        ├── styles/                   # 全局样式
        └── test/                     # Vitest 公共测试设置
```

## 快速开始

### 一键启动（推荐）

双击 `start.bat`，自动启动后端和前端，打开浏览器。

停止服务：在 `start.bat` 窗口中输入 `stop` 回车，或直接双击 `stop.bat`。

### 手动启动

```bash
# 终端 1：启动后端（端口 3001）
cd backend
python main.py

# 终端 2：启动前端（端口 5173）
cd frontend
npx vite
```

浏览器打开 `http://localhost:5173`

### 换电脑使用

把整个项目文件夹拷过去，双击 `setup.bat`，自动安装 Python、Node.js、ADB 和所有依赖。

## 端口说明

| 端口 | 用途 |
|------|------|
| 5555 或自定义 | ADB 无线调试（电脑 ↔ 手机），可在设备管理中自定义 |
| 3001 | 后端 API + WebSocket |
| 5173 | 前端页面 |

## 架构说明

系统采用前后端分离架构。浏览器通过 Vite 提供的同源 `/api` 和 `/socket.io` 代理访问 FastAPI 服务，后端统一管理设备发现、采集会话、指标持久化和报告导出。

前端按职责分为四层：

- `components/` 负责监控面板、实时采集、历史图表、测试报告和设备管理等页面展示与交互。
- `context/GameScopeContext.jsx` 保存平台、设备、包名、采集状态和实时指标，并接收 Socket.IO 推送。
- `hooks/` 封装设备选择、采集启停、会话加载和指标历史等业务流程，页面之间共享同一采集状态。
- `api.js` 统一处理 HTTP 请求、错误响应和文件下载，避免页面重复实现请求逻辑。

后端由 `main.py` 暴露 REST 和 Socket.IO 接口，`services/collection_service.py` 编排采集生命周期，`collectors/` 隔离 Android 与 iOS 平台差异，`utils/report_generator.py` 负责会话数据汇总及 Excel/PDF 导出。

采集启动和停止通过 REST 完成，实时性能数据通过 Socket.IO 推送。每条实时数据包含会话标识，前端只接收当前活动会话的数据，避免旧会话消息污染当前界面。

## 测试

前端测试分为两层：

- Vitest + Testing Library 覆盖 API、上下文、hooks 和指标工具等模块行为。
- Playwright 覆盖浏览器核心流程，通过网络路由模拟 REST 与 Socket.IO 后端，不依赖本地 FastAPI、ADB、tidevice 或真实设备。

Playwright 使用本机已安装的 Microsoft Edge（channel: msedge）运行，无需下载浏览器。若需要换成 Chromium，可将 `frontend/playwright.config.js` 中 `channel: 'msedge'` 删除并执行：

```bash
cd frontend
npx playwright install chromium
```

执行前端质量检查：

```bash
cd frontend
npm run lint
npm run test
npm run e2e
npm run build
```

Playwright 会自动启动 Vite。核心 mock E2E 覆盖应用加载、Android/iOS 平台与设备切换、录制采集启停、报告空状态和主导航；真实后端、设备连接与性能数据准确性需要在集成环境中单独验证。失败时的截图和 trace 输出到 `frontend/test-results/`，HTML 报告输出到 `frontend/playwright-report/`。

## 使用流程

### 1. 平台选择

在侧边栏顶部可切换 **Android / iOS** 平台：

- **Android**：通过 ADB 连接，支持 USB 和 WiFi 无线
- **iOS**：通过 tidevice 连接，需 USB 数据线 + iTunes 驱动

### 2. 连接设备

#### Android 设备

**USB 连接：**
1. 设备开启开发者选项：设置 → 关于手机 → 连续点击"版本号" 7 次
2. 开启 USB 调试：设置 → 开发者选项 → USB 调试
3. USB 数据线连接电脑，在设备上允许调试授权
4. 打开"设备管理"页面确认设备已识别

**无线连接（需先 USB 授权一次）：**
1. 手机和电脑连同一个 WiFi
2. 设置 → 开发者选项 → 开启"无线调试"
3. 在"设备管理"页面输入设备 IP 和端口号（默认 5555，可自定义），点击连接
4. 连接成功后设备列表会显示"无线"标签

#### iOS 设备

**前置条件：**
1. 安装 iTunes（Windows 上需要 Apple USB 驱动）：https://www.apple.com/itunes/
2. 安装 tidevice：`pip install tidevice`（setup.bat 会自动安装）

**连接步骤：**
1. USB 数据线连接 iOS 设备到电脑
2. 在设备上信任此电脑
3. 切换到 iOS 平台，设备列表将自动显示已连接的 iOS 设备
4. 无需越狱，支持 iOS 14+

### 3. 采集性能数据

系统提供**统一的采集模式**，通过 `record` 开关控制是否保存数据用于报告导出：

| 页面 | 启动方式 | 停止方式 | 特点 |
|------|---------|---------|------|
| **监控面板** (Dashboard) | 输入包名 → 600ms 后自动开始 | 清空包名即停止 | 实时展示，可切换记录开关 |
| **实时采集** (LiveMonitor) | 输入包名自动监控，点击「开始记录」开启记录 | 点击「停止记录」或清空包名 | 支持计时（时长）采集，间隔/时长可监控中调整 |

> 两种入口共享同一个采集器，同时只能运行一个。包名输入框全局同步。

**iOS**：采集入口与操作和 Android 完全一致，仅连接方式（USB）与包名（Bundle ID）不同，详见 [6. iOS 使用流程](#6-ios-使用流程)。

### 4. 监控面板（Dashboard）

轻量级实时监控，适合快速查看游戏性能：

1. 进入"监控面板"页面
2. 输入游戏包名（Android 如 `com.tencent.tmgp.sgame`，iOS 如 `com.tencent.sgame`）
3. 等待 600ms，监控**自动开始**，实时指标卡片和图表开始更新
4. 选择**采集时长**：无限 / 30秒 / 1分钟 / 3分钟 / 5分钟 / 10分钟 / 30分钟 / 自定义
5. 打开**记录数据**开关，采集数据将保存用于报告导出
6. **清空包名输入框**即可自动停止采集
7. 修改包名会自动切换（停旧的、启新的），无需手动停止
8. 页面显示**数据流入状态指示器**：数据收集中 / 数据中断 / 等待数据

### 5. 实时采集（LiveMonitor）

完整数据采集，支持计时和报告导出：

1. 进入"实时采集"页面
2. 输入游戏包名（与监控面板自动同步），等待 600ms **自动开始监控**（仅展示数据，不记录）
3. 选择采集间隔（500ms 高频 / 1000ms 标准 / 2000ms 低频 / 5000ms 省电）
4. 选择采集时长：无限 / 30秒 / 1分钟 / 3分钟 / 5分钟 / 10分钟 / 30分钟 / 自定义
5. 间隔与时长可在监控进行中随时调整，点击「开始记录」后按当前设置生效
6. 点击「开始记录」，开始记录数据并用于报告导出，观察 HUD 面板实时数据变化和趋势曲线
7. 点击「停止记录」停止记录并回到自动监控；**清空包名**则停止监控
8. 设定了时长会在记录到点后自动停止，倒计时最后 10 秒红色闪烁提醒
9. 页面同样显示**数据流入状态指示器**

### 6. iOS 使用流程

iOS 采集能力与 Android 对等（FPS / CPU / GPU / 内存 / 网络），入口与操作一致，区别在于连接方式和包名：

1. **前置条件**
   - 安装 **iTunes**（提供 Apple Mobile Device Support / usbmuxd 驱动，iOS USB 连接必需）
   - tidevice 已随 `setup.bat` 自动安装（或 `pip install tidevice`）
   - iPhone 通过 **USB 数据线**连接电脑，解锁并点击「信任此电脑」
2. **切换平台**：侧边栏底部「平台」区点击 **iOS**，确认侧边栏显示「tidevice 就绪」
3. **选择设备**：设备列表自动列出 USB 上的 iOS 设备，单台自动选中、多台手动点击选择
4. **输入 Bundle ID 采集**：在包名输入框输入被测 App 的 Bundle ID（如 `com.tencent.sgame`），监控面板 / 实时采集操作与 Android 相同（输入包名自动监控，点「开始记录」正式记录）
5. **查看结果**：数据图表 / 测试报告导出 Excel / PDF，与 Android 一致

**iOS 指标支持范围**

| 指标 | 支持 | 说明 |
|------|------|------|
| FPS / CPU / GPU / 内存 / 网络 | ✓ | 通过 tidevice 获取 |
| 温度 / 电量 | ✗ | 显示 N/A |

**限制**：iOS 仅支持 USB 连接，无无线调试；采集进行中不能切换平台。

### 7. 常见问题（iOS）

| 问题 | 原因 / 处理 |
|------|------------|
| 侧边栏显示「tidevice 不可用」 | 后端环境未安装 tidevice：`pip install tidevice` 后重启后端 |
| 设备列表为空 | iTunes / Apple Mobile Device Support 未安装或服务未启动；设备未「信任此电脑」；换原装数据线 |
| 温度 / 电量显示 N/A | iOS 暂不支持这两项指标，属预期 |
| 采集中无法切换平台 | 先停止采集或清空包名 |

### 8. 查看数据

采集完成后：
- **数据图表**：选择历史会话，查看 FPS+CPU、内存+温度、卡顿率+网络延迟的组合分析图表
- **测试报告**：查看性能评分（优秀/良好/需优化），一键导出 PDF 和 Excel

## 采集指标说明

### FPS（帧率）

**Android：** 采用**自适应方法发现**策略，分为两个阶段：

**探测阶段（3 轮）：**
并行测试所有 FPS 采集方法，累计成功率，自动筛选出当前设备可用的方法：

| 方法 | 说明 |
|------|------|
| `sf-clear` | SurfaceFlinger --latency-clear 清空缓冲区后读取实时帧（最高精度） |
| `sf` | SurfaceFlinger --latency 多级 surface 匹配 |
| `sf-full` | dumpsys SurfaceFlinger 全量解析 presentTime |
| `framestats` | dumpsys gfxinfo framestats 帧时间解析 |
| `totalframes` | gfxinfo 总帧数差值法（Unity/Unreal 游戏适用） |
| `stats` | gfxinfo 统计摘要差值法 |
| `window` | dumpsys window 帧统计 |
| `activity` | dumpsys activity 帧信息 |
| `gpu-counter` | GPU 帧计数器（root 设备） |

**稳定阶段：** 探测完成后，仅使用活跃方法按优先级采集，连续 3 次失败自动降级禁用。

**iOS：** 基于 tidevice Performance API 实时获取 FPS 数据。

**智能缓存：** 无数据时使用上次有效值兜底（最多 3 次），确保数据连续性。

**Android 16 兼容**：适配 `dumpsys SurfaceFlinger --list` 返回的 `RequestedLayerState{...}` 新格式，正确解析层名以获取帧数据。

### CPU

分为**全局 CPU** 和**应用 CPU** 两个独立指标：

| 平台 | 指标 | 数据来源 | 说明 |
|------|------|---------|------|
| Android | 全局 CPU | `dumpsys cpuinfo` | 系统整体 CPU 使用率，已按核心数归一化（0-100%） |
| Android | 应用 CPU | `dumpsys cpuinfo` | 目标游戏进程 CPU 使用率，已按核心数归一化（0-100%） |
| Android | 各核心 | `dumpsys cpuinfo` | 每核心独立使用率 |
| iOS | 应用 CPU | tidevice Performance | 目标应用 CPU 使用率（0-100%） |

### GPU

**Android：** 支持多芯片厂商，8 级降级采集策略：

| 优先级 | 路径/方法 | 适用芯片 |
|--------|----------|----------|
| 1 | `/sys/class/kgsl/kgsl-3d0/` | Qualcomm Adreno（root） |
| 2 | `/sys/class/misc/mali0/device/` | ARM Mali（root） |
| 3 | `/sys/kernel/gpu/` | 联发科（root） |
| 4 | `/sys/devices/platform/` | 海思 Kirin（root） |
| 5 | `/sys/class/devfreq/` | 三星 Exynos（root） |
| 6 | `dumpsys SurfaceFlinger` | 非 root 设备 |
| 7 | `/sys/class/kgsl/` 子路径 | 高通备用路径 |
| 8 | 帧时间反推估算 | 非 root 设备兜底 |

**iOS：** 基于 tidevice Performance API 获取 GPU 使用率。

### 内存

| 平台 | 指标 | 说明 |
|------|------|------|
| Android | 系统运行内存 | 总量 / 已用 / 可用，百分比展示 |
| Android | 应用 PSS | 进程实际物理内存占用 |
| Android | 应用 RSS | 进程驻留内存 |
| Android | Native Heap | Native 层堆内存 |
| Android | Dalvik Heap | Java 层堆内存 |
| iOS | 应用内存 | 目标应用内存使用量 |

### 温度

| 平台 | 指标 | 来源 |
|------|------|------|
| Android | CPU 温度 | `/sys/class/thermal/thermal_zone*/temp` |
| Android | GPU 温度 | `/sys/class/thermal/thermal_zone*/temp` |
| Android | 电池温度 | `/sys/class/thermal/thermal_zone*/temp` |
| iOS | 温度 | 暂不支持，显示 "N/A" |

### 其他指标

| 平台 | 指标 | 数据来源 | 说明 |
|------|------|---------|------|
| Android | 电量 | `dumpsys battery` | 电量百分比、充放电状态 |
| iOS | 电量 | 暂不支持，显示 "N/A" | - |
| 双平台 | 网络 | ping / tidevice | 延迟、丢包率、网络类型（WiFi/移动数据） |

## 报告评分标准

### 应用 CPU 评分

| 等级 | 范围 |
|------|------|
| 优秀 | < 30% |
| 良好 | 30% - 50% |
| 需优化 | > 50% |

### 全局 CPU 评分

| 等级 | 范围 |
|------|------|
| 优秀 | < 50% |
| 良好 | 50% - 70% |
| 需优化 | > 70% |

## 技术栈

| 层 | 技术 |
|----|------|
| 前端框架 | React 18 + React Router 6 |
| 构建工具 | Vite 5 |
| 图表库 | Recharts |
| 图标库 | Lucide React |
| 后端框架 | FastAPI (Python 3.12+) |
| 实时通信 | python-socketio (Socket.IO) |
| 报告生成 | openpyxl (Excel) + ReportLab (PDF) |
| Android 采集 | ADB Shell 命令 |
| iOS 采集 | tidevice |
| 服务运行 | uvicorn (ASGI) |

## 兼容性

| 项目 | 支持范围 |
|------|---------|
| Android 版本 | 6.0 - 16 |
| iOS 版本 | 14+ |
| 游戏引擎 | Unity、Unreal、Cocos2d-x、ET 等 |
| 芯片厂商 | Qualcomm、MediaTek、HiSilicon、Samsung、ARM |
| Android 连接方式 | USB、WiFi 无线 |
| iOS 连接方式 | USB |
| 设备权限 | 非 root / 非越狱设备也可采集大部分指标 |

## 设计风格

- 深色赛博朋克主题，深蓝黑底色
- Orbitron 英文字体 + 思源黑体中文字体
- 霓虹青色 (#00f0ff) 主色调，多色指标区分
- 网格背景 + 扫描线叠加效果
- HUD 大字数字显示，实时发光动画
- 玻璃拟态卡片面板