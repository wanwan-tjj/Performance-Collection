# GameScope - 手游性能采集系统

科幻风格的手游性能采集工具，通过 ADB 连接 Android 设备（支持 USB 和无线），实时采集游戏运行时的 FPS、CPU、GPU、内存、温度、电量、网络延迟等性能指标，支持数据可视化、报告生成及 PDF/Excel 导出。

## 项目结构

```
Performance Collection/
├── README.md
├── setup.bat                         # 一键环境安装脚本
├── start.bat                         # 一键启动服务脚本
├── backend_start.bat                 # 后端启动包装脚本
├── frontend_start.bat                # 前端启动包装脚本
├── backend/                          # Node.js 后端
│   ├── package.json
│   ├── server.js                     # Express + Socket.IO 服务入口
│   ├── adb-collector.js              # ADB 数据采集引擎（核心）
│   └── utils/
│       └── report-generator.js       # PDF & Excel 报告生成器
│
└── frontend/                         # React 前端
    ├── package.json
    ├── vite.config.js                # Vite 配置（含 API 代理）
    ├── index.html
    └── src/
        ├── main.jsx                  # 应用入口
        ├── App.jsx                   # 根组件（路由 + 布局）
        ├── App.css                   # 布局样式
        ├── styles/
        │   └── global.css            # 全局主题 & 通用组件样式
        └── components/
            ├── Dashboard.jsx/.css    # 首页仪表盘
            ├── LiveMonitor.jsx/.css  # 实时采集页（HUD 可视化）
            ├── DataCharts.jsx/.css   # 历史数据图表分析
            ├── ReportGenerator.jsx/.css  # 测试报告生成
            └── DeviceManager.jsx/.css    # 设备连接管理
```

## 快速开始

### 一键启动（推荐）

双击 `start.bat`，自动启动后端和前端，打开浏览器。

### 手动启动

```bash
# 终端 1：启动后端（端口 3001）
cd backend
node server.js

# 终端 2：启动前端（端口 5173）
cd frontend
npx vite
```

浏览器打开 `http://localhost:5173`

### 换电脑使用

把整个项目文件夹拷过去，双击 `setup.bat`，自动安装 Node.js、ADB 和 npm 依赖。

## 端口说明

| 端口 | 用途 |
|------|------|
| 5555 或自定义 | ADB 无线调试（电脑 ↔ 手机），可在设备管理中自定义 |
| 3001 | 后端 API + WebSocket |
| 5173 | 前端页面 |

## 使用流程

### 1. 连接设备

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

### 2. 多设备选择

当同时连接多台设备时，"实时采集"页面会自动出现设备下拉框：
- 选择目标设备后，采集数据只来自该设备
- 未选择时自动使用唯一设备

### 3. 开始采集

1. 进入"实时采集"页面
2. 输入游戏包名（如 `com.tencent.tmgp.sgame`）
3. 选择采集间隔（500ms 高频 / 1000ms 标准 / 2000ms 低频 / 5000ms 省电）
4. 选择采集时长：无限 / 30秒 / 1分钟 / 3分钟 / 5分钟 / 10分钟 / 30分钟 / 自定义
5. 点击"开始采集"，观察 HUD 面板实时数据变化和趋势曲线
6. 设定了时长会自动停止，倒计时最后 10 秒红色闪烁提醒

### 4. 查看数据

采集完成后：
- **数据图表**：选择历史会话，查看 FPS+CPU、内存+温度、卡顿率+网络延迟的组合分析图表
- **测试报告**：查看性能评分（优秀/良好/需优化），一键导出 PDF 和 Excel

## 采集指标说明

### FPS（帧率）

采用 **10 种采集方法**并行执行、按优先级选择最佳结果：

| 优先级 | 方法 | 说明 |
|--------|------|------|
| 1 | SurfaceFlinger --latency-clear | 清空缓冲区后读取实时帧，最精确 |
| 2 | SurfaceFlinger --latency | 多 surface 匹配，兼容新旧 Android |
| 3 | SurfaceFlinger 全量解析 | 不依赖 --latency，兼容更多设备 |
| 4 | gfxinfo framestats | Android 原生 UI 帧统计 |
| 5 | gfxinfo 总帧数差值 | 基于总帧数增量计算 |
| 6 | gfxinfo stats | 基于统计差值计算 |
| 7 | dumpsys window | 窗口帧率信息 |
| 8 | dumpsys activity | Activity 帧信息 |
| 9 | GPU 帧计数器 | root 设备专用 |

**Unity/ET 游戏兼容**：自动检测游戏引擎类型，Unity 游戏将跳过 gfxinfo 系列方法（SurfaceView 渲染不走 HWUI 管线），优先使用 SurfaceFlinger 方法采集。

**Android 16 兼容**：适配 `dumpsys SurfaceFlinger --list` 返回的 `RequestedLayerState{...}` 新格式，正确解析层名以获取帧数据。

### CPU

分为**全局 CPU** 和**应用 CPU** 两个独立指标：

| 指标 | 数据来源 | 说明 |
|------|---------|------|
| 全局 CPU | `dumpsys cpuinfo` | 系统整体 CPU 使用率，已按核心数归一化（0-100%） |
| 应用 CPU | `dumpsys cpuinfo` | 目标游戏进程 CPU 使用率，已按核心数归一化（0-100%） |
| 各核心 | `dumpsys cpuinfo` | 每核心独立使用率 |

### GPU

支持多芯片厂商，8 级降级采集策略：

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

### 内存

| 指标 | 说明 |
|------|------|
| 系统运行内存 | 总量 / 已用 / 可用，百分比展示 |
| 应用 PSS | 进程实际物理内存占用 |
| 应用 RSS | 进程驻留内存 |
| Native Heap | Native 层堆内存 |
| Dalvik Heap | Java 层堆内存 |

### 温度

| 指标 | 来源 |
|------|------|
| CPU 温度 | `/sys/class/thermal/thermal_zone*/temp` |
| GPU 温度 | `/sys/class/thermal/thermal_zone*/temp` |
| 电池温度 | `/sys/class/thermal/thermal_zone*/temp` |

### 其他指标

| 指标 | 数据来源 | 说明 |
|------|---------|------|
| 电量 | `dumpsys battery` | 电量百分比、充放电状态 |
| 网络 | `ping` | 延迟、丢包率、网络类型（WiFi/移动数据） |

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
| 后端框架 | Express 4 |
| 实时通信 | Socket.IO 4 |
| 报告生成 | ExcelJS + PDFKit |
| 数据采集 | ADB Shell 命令 |

## 兼容性

| 项目 | 支持范围 |
|------|---------|
| Android 版本 | 6.0 - 16 |
| 游戏引擎 | Unity、Unreal、Cocos2d-x、ET 等 |
| 芯片厂商 | Qualcomm、MediaTek、HiSilicon、Samsung、ARM |
| 连接方式 | USB、WiFi 无线 |
| 设备权限 | 非 root 设备也可采集大部分指标 |

## 设计风格

- 深色赛博朋克主题，深蓝黑底色
- Orbitron 英文字体 + 思源黑体中文字体
- 霓虹青色 (#00f0ff) 主色调，多色指标区分
- 网格背景 + 扫描线叠加效果
- HUD 大字数字显示，实时发光动画
- 玻璃拟态卡片面板