const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);

class ADBCollector {
  constructor() {
    this.isCollecting = false;
    this.packageName = '';
    this.deviceId = '';           // 指定设备序列号，空串表示自动选择唯一设备
    this.interval = null;
    this._nextTimer = null;        // setTimeout 定时器（替代 setInterval 的链式调度）
    this._collecting = false;      // 并发保护：防止采集周期重叠
    this.intervalMs = 1000;
    this.dataCallback = null;
    this._onStopped = null;           // 停止时的回调
    this._deviceCapabilities = null;  // 设备能力缓存
    this._lastFpsValue = null;        // 上次有效 FPS 值缓存
    this._fpsNullCount = 0;           // 连续无 FPS 计数
    this._collectCount = 0;           // 采集次数（用于诊断日志节流）
    this._isUnityGame = false;        // 是否检测到 Unity 游戏
    this._lastSfSurface = '';         // 上次成功匹配的 SurfaceFlinger surface 名称
    this._lastGPUFrames = 0;          // GPU 计数器上次帧数
    this._lastGPUFramesTime = 0;      // GPU 计数器上次时间
    this._lastActivityFrames = 0;     // activity 帧计数上次值
    this._lastActivityTime = 0;       // activity 帧计数上次时间

    // === FPS 方法自适应选择 ===
    this._fpsDiscoveryPhase = true;      // 探测阶段标记
    this._fpsDiscoveryRound = 0;         // 探测轮次计数
    this._fpsMethodStates = {};          // 每个方法状态：'unknown'|'active'|'disabled'
    this._fpsMethodFailCounts = {};      // 每个方法连续失败次数
    this._fpsDiscoveryResults = {};      // 探测期结果累积
  }

  // 拼接 adb 命令，自动带 -s 指定设备
  _adb(cmd) {
    if (this.deviceId) {
      return `adb -s ${this.deviceId} ${cmd}`;
    }
    return `adb ${cmd}`;
  }

  async checkADB() {
    try {
      const { stdout } = await execAsync('adb version', { timeout: 8000 });
      return { available: true, version: stdout.split('\n')[0].trim() };
    } catch (err) {
      let error = 'ADB未安装或未添加到PATH';
      if (err.killed) {
        error = 'ADB 服务响应超时（8秒），请检查 ADB 进程是否正常';
      } else if (err.code === 'ENOENT') {
        error = 'ADB未安装或未添加到PATH';
      } else {
        error = `ADB 检测失败: ${err.message}`;
      }
      return { available: false, error };
    }
  }

  async listDevices() {
    try {
      const { stdout } = await execAsync('adb devices', { timeout: 5000 });
      const lines = stdout.split('\n').slice(1).filter(l => l.trim());
      const devices = [];
      for (const line of lines) {
        const parts = line.trim().split('\t');
        if (parts.length >= 2) {
          devices.push({
            id: parts[0],
            status: parts[1],
            isWireless: parts[0].includes(':'),  // 含冒号说明是无线连接 (IP:PORT)
          });
        }
      }
      return devices;
    } catch {
      return [];
    }
  }

  // 无线连接设备
  async connectWireless(ip, port = 5555) {
    try {
      const { stdout } = await execAsync(`adb connect ${ip}:${port}`, { timeout: 10000 });
      const trimmed = stdout.trim();
      if (trimmed.includes('connected') || trimmed.includes('already connected')) {
        this.deviceId = `${ip}:${port}`;
        return { success: true, message: trimmed, deviceId: this.deviceId };
      }
      return { success: false, message: trimmed };
    } catch (err) {
      return { success: false, message: err.killed ? 'ADB 连接超时（10秒）' : err.message };
    }
  }

  // 断开无线连接
  async disconnectWireless(ip, port = 5555) {
    try {
      const { stdout } = await execAsync(`adb disconnect ${ip}:${port}`, { timeout: 10000 });
      if (this.deviceId === `${ip}:${port}`) {
        this.deviceId = '';
      }
      return { success: true, message: stdout.trim() };
    } catch (err) {
      return { success: false, message: err.killed ? 'ADB 断开超时（10秒）' : err.message };
    }
  }

  // 设置当前使用的设备
  setDevice(deviceId) {
    this.deviceId = deviceId || '';
  }

  async getDeviceInfo() {
    const tryGetInfo = async () => {
      const [model, android, brand, sdk] = await Promise.all([
        this._adbShell('getprop ro.product.model'),
        this._adbShell('getprop ro.build.version.release'),
        this._adbShell('getprop ro.product.brand'),
        this._adbShell('getprop ro.build.version.sdk'),
      ]);
      return {
        model: model.trim(),
        androidVersion: android.trim(),
        brand: brand.trim(),
        sdkVersion: sdk.trim(),
      };
    };

    try {
      return await tryGetInfo();
    } catch {
      // 如果指定设备（deviceId）不可达，回退到自动选择设备
      if (this.deviceId) {
        const savedId = this.deviceId;
        this.deviceId = '';
        try {
          return await tryGetInfo();
        } catch {
          return null;
        } finally {
          this.deviceId = savedId;
        }
      }
      return null;
    }
  }

  async _adbShell(cmd) {
    const { stdout } = await execAsync(this._adb(`shell ${cmd}`), {
      maxBuffer: 2 * 1024 * 1024,
      timeout: 3000,  // 3秒超时，防止子进程累积
    });
    return stdout;
  }

  async _adbShellNoError(cmd) {
    try {
      const { stdout } = await execAsync(this._adb(`shell ${cmd}`), {
        maxBuffer: 2 * 1024 * 1024,
        timeout: 5000,
      });
      return stdout;
    } catch {
      return '';
    }
  }

  // 带超时和 maxBuffer 的 adb 命令执行（防止命令挂起和缓冲区溢出）
  _execAdb(cmd, timeoutMs = 8000) {
    return execAsync(cmd, {
      maxBuffer: 2 * 1024 * 1024,  // 2MB，防止 dumpsys 大输出被截断
      timeout: timeoutMs,
    });
  }

  // --- FPS 采集 ---
  // 上次采集的总帧数（用于 gfxinfo 总帧数差值法）
  _lastTotalFrames = 0;
  _lastFpsTimestamp = 0;
  // 上次 gfxinfo 统计数据（用于 stats 差值法）
  _lastGfxStats = null;
  _lastGfxStatsTime = 0;

  // 从 RequestedLayerState{...} 格式中提取实际层名
  // Android 14+ 的 dumpsys SurfaceFlinger --list 返回 RequestedLayerState{HEX NAME#ID ...} 格式
  _parseSfLayerName(rawLine) {
    const trimmed = rawLine.trim();
    // 匹配 RequestedLayerState{HEX_PREFIX LAYER_NAME#ID ...}
    const match = trimmed.match(/^RequestedLayerState\{(?:[a-f0-9]+\s+)?(.+?)(?:\s+parentId=|\s+relativeParentId=|\s+z=|\s*!\w+\}|$)/);
    if (match) {
      return match[1].trim();
    }
    // 旧格式：直接返回整行
    return trimmed;
  }

  // 检测是否为 Unity 游戏（SurfaceView 渲染，跳过 gfxinfo 方法）
  async _detectUnityGame() {
    try {
      const { stdout } = await this._execAdb(
        this._adb('shell "dumpsys SurfaceFlinger --list 2>/dev/null"')
      );
      const rawLines = stdout.split('\n').filter(l => l.trim());
      const surfaces = rawLines.map(l => this._parseSfLayerName(l));
      const hasSurfaceView = surfaces.some(s =>
        s.toLowerCase().includes('surfaceview') &&
        (s.includes(this.packageName) || s.includes('com.unity3d'))
      );
      const hasUnitySurface = surfaces.some(s =>
        s.toLowerCase().includes('unity') || s.includes('com.unity3d')
      );
      if (hasSurfaceView || hasUnitySurface) {
        console.log(`[Unity游戏检测] 检测到SurfaceView/Unity渲染，将跳过gfxinfo方法`);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // 初始化 FPS 方法状态（每次 startCollecting 时调用）
  _initFPSMethodStates() {
    const allMethods = ['sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes', 'stats', 'window', 'activity', 'gpu-counter'];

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

  // 探测阶段：运行一轮所有 unknown 方法
  async _runDiscoveryRound() {
    this._fpsDiscoveryRound++;
    const DISCOVERY_ROUNDS = 3;
    console.log(`[FPS方法发现] 探测轮次 ${this._fpsDiscoveryRound}/${DISCOVERY_ROUNDS}`);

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

    const unknownMethods = Object.keys(methodMap).filter(
      m => this._fpsMethodStates[m] === 'unknown'
    );

    if (unknownMethods.length === 0) {
      this._fpsDiscoveryPhase = false;
      console.log('[FPS方法发现] 所有方法状态已确定，提前结束探测');
      return this._collectFPSNormal();
    }

    const PRIORITY_ORDER = [
      'sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes',
      'stats', 'window', 'activity', 'gpu-counter',
    ];

    // 顺序执行 unknown 方法，找到第一个有效值即停止（减少 ADB 并发压力）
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

    for (const { name, result } of results) {
      if (!this._fpsDiscoveryResults[name]) {
        this._fpsDiscoveryResults[name] = { valid: 0, total: 0 };
      }
      this._fpsDiscoveryResults[name].total++;
      if (result && result.fps > 0 && result.fps <= 120) {
        this._fpsDiscoveryResults[name].valid++;
      }
    }

    if (this._fpsDiscoveryRound >= DISCOVERY_ROUNDS) {
      this._finalizeDiscovery();
      this._fpsDiscoveryPhase = false;
    }

    return this._pickBestFromDiscovery(results);
  }

  // 探测结束：根据累计结果标记每个方法的状态
  _finalizeDiscovery() {
    const counts = { active: 0, disabled: 0 };

    for (const [name, stats] of Object.entries(this._fpsDiscoveryResults)) {
      if (stats.valid > 0) {
        this._fpsMethodStates[name] = 'active';
        counts.active++;
      } else {
        this._fpsMethodStates[name] = 'disabled';
        counts.disabled++;
      }
    }

    for (const [name, state] of Object.entries(this._fpsMethodStates)) {
      if (state === 'unknown') {
        this._fpsMethodStates[name] = 'disabled';
        counts.disabled++;
      }
    }

    const activeList = Object.entries(this._fpsMethodStates)
      .filter(([, s]) => s === 'active').map(([n]) => n).join(', ') || '(无)';
    console.log(`[FPS方法发现] 探测完成 → active=${counts.active}, disabled=${counts.disabled}`);
    console.log(`[FPS方法发现] active: ${activeList}`);
  }

  // 从探测结果中按优先级取最佳值
  _pickBestFromDiscovery(results) {
    const PRIORITY_ORDER = [
      'sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes',
      'stats', 'window', 'activity', 'gpu-counter',
    ];

    const valid = results
      .filter(r => r.result && r.result.fps > 0 && r.result.fps <= 120)
      .map(r => ({ ...r.result, _fpsMethod: r.name }));

    for (const p of PRIORITY_ORDER) {
      const match = valid.find(v => v._fpsMethod === p);
      if (match) return match;
    }

    return null;
  }

  // 稳定阶段：仅调用 active 方法
  async _collectFPSNormal() {
    const PRIORITY_ORDER = [
      'sf-clear', 'sf', 'sf-full', 'framestats', 'totalframes',
      'stats', 'window', 'activity', 'gpu-counter',
    ];
    const DISABLE_THRESHOLD = 3;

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

    const sortedActive = PRIORITY_ORDER.filter(m => activeMethods.includes(m));

    // 顺序执行 active 方法，找到第一个有效值即停止（减少 ADB 并发）
    const results = [];
    for (const name of sortedActive) {
      try {
        const result = await methodMap[name]();
        results.push({ name, result });
        if (result && result.fps > 0 && result.fps <= 120) break; // 找到有效值，提前退出
      } catch {
        results.push({ name, result: null });
      }
    }

    for (const { name, result } of results) {
      if (result && result.fps > 0 && result.fps <= 120) {
        this._fpsMethodFailCounts[name] = 0;
      } else {
        this._fpsMethodFailCounts[name] = (this._fpsMethodFailCounts[name] || 0) + 1;
        if (this._fpsMethodFailCounts[name] >= DISABLE_THRESHOLD) {
          this._fpsMethodStates[name] = 'disabled';
          console.log(`[FPS动态降级] ${name} 连续${DISABLE_THRESHOLD}次失败，已禁用`);
        }
      }
    }

    for (const p of PRIORITY_ORDER) {
      const match = results.find(r => r.name === p && r.result && r.result.fps > 0);
      if (match) return { ...match.result, _fpsMethod: match.name };
    }

    return null;
  }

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

  // 方式1: SurfaceFlinger --latency-clear（清空缓冲区后读取实时帧，最精确）
  async _collectFPSFromSurfaceFlingerClear() {
    if (!this._lastSfSurface) return null;
    try {
      // 清空缓冲区
      await this._execAdb(
        this._adb(`shell "dumpsys SurfaceFlinger --latency-clear \\"${this._lastSfSurface}\\" 2>/dev/null"`)
      ).catch(() => {});
      // 等待约 200ms 让新帧填充
      await new Promise(r => setTimeout(r, 200));
      // 读取实时帧数据
      const { stdout } = await this._execAdb(
        this._adb(`shell "dumpsys SurfaceFlinger --latency \\"${this._lastSfSurface}\\" 2>/dev/null"`)
      );
      const lines = stdout.split('\n').filter(l => l.trim());
      if (lines.length <= 1) return null;

      // 收集实际呈现的帧时间戳（第3列 = actual present time）
      const actualTimestamps = [];
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].trim().split(/\s+/);
        if (parts.length >= 3) {
          const actual = parseInt(parts[2]);  // 第3列是实际呈现时间
          if (actual > 0) {
            actualTimestamps.push(actual);
          }
        }
      }

      if (actualTimestamps.length >= 2) {
        // 计算帧间隔
        const frameTimes = [];
        for (let i = 1; i < actualTimestamps.length; i++) {
          const frameTimeMs = (actualTimestamps[i] - actualTimestamps[i - 1]) / 1_000_000;
          if (frameTimeMs > 0 && frameTimeMs < 100) {
            frameTimes.push(frameTimeMs);
          }
        }
        if (frameTimes.length > 0) {
          return this._calcFPSMetrics(frameTimes);
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // 方式2: 通过 SurfaceFlinger 获取帧时间（兼容新旧 Android，多 surface 匹配）
  async _collectFPSFromSurfaceFlinger() {
    try {
      const { stdout: listOut } = await this._execAdb(
        this._adb('shell "dumpsys SurfaceFlinger --list 2>/dev/null"')
      );
      const rawLines = listOut.split('\n').filter(l => l.trim());
      if (rawLines.length === 0) return null;

      // 解析层名（Android 14+ 为 RequestedLayerState{...} 格式）
      const surfaces = rawLines.map(l => this._parseSfLayerName(l));

      // 多级 surface 匹配策略（按优先级排列）
      const candidates = [];

      // 1) SurfaceView + 包名（Unity/ET 游戏最常见）
      for (const s of surfaces) {
        if (s.toLowerCase().includes('surfaceview') && s.includes(this.packageName)) {
          candidates.push(s);
        }
      }
      // 2) ActivityRecord 层（Android 14+ 上 SurfaceView 的 --latency 常为空，活动记录层有数据）
      for (const s of surfaces) {
        if (s.includes(this.packageName) && s.includes('com.unity3d.player') &&
            !s.toLowerCase().includes('surfaceview') && !candidates.includes(s)) {
          candidates.push(s);
        }
      }
      // 3) UnityPlayer 相关
      for (const s of surfaces) {
        if ((s.toLowerCase().includes('unity') || s.includes('com.unity3d.player')) && !candidates.includes(s)) {
          candidates.push(s);
        }
      }
      // 4) 包名匹配 + 排除 Banner/TaskBar 等系统层
      for (const s of surfaces) {
        if (s.includes(this.packageName) &&
            !s.includes('Banner') && !s.includes('TaskBar') && !s.includes('StatusBar') &&
            !candidates.includes(s)) {
          candidates.push(s);
        }
      }
      // 5) 仅包名匹配
      for (const s of surfaces) {
        if (s.includes(this.packageName) && !candidates.includes(s)) {
          candidates.push(s);
        }
      }
      // 6) 尝试从 surface 名称中提取包名片段（部分游戏用缩写）
      const pkgParts = this.packageName.split('.');
      const shortName = pkgParts[pkgParts.length - 1];
      for (const s of surfaces) {
        if (s.toLowerCase().includes(shortName.toLowerCase()) &&
            !s.includes('Banner') && !candidates.includes(s)) {
          candidates.push(s);
        }
      }
      // 7) 取第一个可见的非系统 surface
      for (const s of surfaces) {
        if (!s.includes('Banner') && !s.includes('TaskBar') &&
            !s.includes('StatusBar') && !s.includes('Wallpaper') &&
            !s.includes('Notification') && !s.includes('Opa') &&
            !candidates.includes(s)) {
          candidates.push(s);
        }
      }

      if (candidates.length === 0) return null;

      // 逐个尝试候选 surface，取第一个返回有效数据的
      for (const targetSurface of candidates) {
        try {
          const { stdout: latencyOut } = await this._execAdb(
            this._adb(`shell "dumpsys SurfaceFlinger --latency \\"${targetSurface}\\" 2>/dev/null"`)
          );
          const lines = latencyOut.split('\n').filter(l => l.trim());
          if (lines.length <= 1) continue;

          // --latency 输出格式: 第1行=刷新周期(ns)，后续行=vsync desired actual (3列，单位ns)
          // 收集所有实际呈现的帧时间戳
          const actualTimestamps = [];
          for (let i = 1; i < lines.length; i++) {
            const parts = lines[i].trim().split(/\s+/);
            if (parts.length >= 3) {
              const vsync = parseInt(parts[0]);
              const actual = parseInt(parts[2]);  // 第3列是实际呈现时间
              if (actual > 0) {
                actualTimestamps.push(actual);
              }
            }
          }

          if (actualTimestamps.length >= 2) {
            // 计算帧间隔（相邻实际呈现时间戳之差），转换为毫秒
            const frameTimes = [];
            for (let i = 1; i < actualTimestamps.length; i++) {
              const frameTimeMs = (actualTimestamps[i] - actualTimestamps[i - 1]) / 1_000_000;
              if (frameTimeMs > 0 && frameTimeMs < 100) {
                frameTimes.push(frameTimeMs);
              }
            }
            if (frameTimes.length > 0) {
              // 缓存成功的 surface 名称，供 clear 方法使用
              this._lastSfSurface = targetSurface;
              return this._calcFPSMetrics(frameTimes);
            }
          }
        } catch {
          continue;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // 方式3: dumpsys gfxinfo framestats（Android 原生 UI）
  async _collectFPSFromGfxInfoFramestats() {
    try {
      const { stdout: gfxInfo } = await this._execAdb(
        this._adb(`shell "dumpsys gfxinfo ${this.packageName} framestats 2>/dev/null"`)
      );

      const lines = gfxInfo.split('\n');
      let inFrameStats = false;
      const frameTimes = [];

      for (const line of lines) {
        if (line.includes('---PROFILEDATA---')) {
          inFrameStats = true;
          continue;
        }
        if (inFrameStats && line.startsWith('---')) break;
        if (inFrameStats && line.trim()) {
          const parts = line.trim().split(',');
          if (parts.length >= 14) {
            const intendedVsync = parseInt(parts[0]);
            const frameCompleted = parseInt(parts[13]);
            if (intendedVsync > 0 && frameCompleted > intendedVsync) {
              frameTimes.push((frameCompleted - intendedVsync) / 1_000_000);
            }
          }
        }
      }

      if (frameTimes.length > 0) {
        return this._calcFPSMetrics(frameTimes);
      }
      return null;
    } catch {
      return null;
    }
  }

  // 方式4: gfxinfo 总帧数差值法（Unity/Unreal 游戏适用）
  async _collectFPSFromTotalFrames() {
    try {
      const { stdout: gfxInfo } = await this._execAdb(
        this._adb(`shell "dumpsys gfxinfo ${this.packageName} 2>/dev/null"`)
      );

      // 匹配多种 "Total frames" 格式
      const totalMatch = gfxInfo.match(/Total frames rendered:\s*(\d+)/i);
      if (!totalMatch) return null;

      const currentTotal = parseInt(totalMatch[1]);
      const now = Date.now();

      if (this._lastTotalFrames > 0 && this._lastFpsTimestamp > 0) {
        const frameDiff = currentTotal - this._lastTotalFrames;
        const timeDiffSec = (now - this._lastFpsTimestamp) / 1000;

        // 处理帧数回绕（应用重启）
        if (frameDiff < 0) {
          this._lastTotalFrames = currentTotal;
          this._lastFpsTimestamp = now;
          return null;
        }

        if (frameDiff > 0 && timeDiffSec > 0.1) {
          const fps = Math.round(frameDiff / timeDiffSec);
          this._lastTotalFrames = currentTotal;
          this._lastFpsTimestamp = now;

          return {
            fps: Math.min(fps, 120),
            avgFrameTime: fps > 0 ? Math.round(1000 / fps * 100) / 100 : 0,
            maxFrameTime: 0,
            totalFrames: frameDiff,
            jankFrames: 0,
            jankRate: 0,
            percentile95: 0,
            percentile99: 0,
          };
        }
      }

      this._lastTotalFrames = currentTotal;
      this._lastFpsTimestamp = now;
      return null;
    } catch {
      return null;
    }
  }

  // 方式5: gfxinfo 统计摘要差值法（替代 total frames，兼容更多设备）
  async _collectFPSFromGfxInfoStats() {
    try {
      const { stdout: gfxInfo } = await this._execAdb(
        this._adb(`shell "dumpsys gfxinfo ${this.packageName} 2>/dev/null"`)
      );

      // 提取统计摘要: "Stats since: ..." 区域
      const statsMatch = gfxInfo.match(/Stats since:\s*(\d+)/);
      const totalMatch = gfxInfo.match(/Total frames rendered:\s*(\d+)/i);
      const jankMatch = gfxInfo.match(/Janky frames:\s*(\d+)\s*\(([\d.]+)%\)/);
      const percentile50 = gfxInfo.match(/50th percentile:\s*(\d+)ms/);
      const percentile90 = gfxInfo.match(/90th percentile:\s*(\d+)ms/);
      const percentile95 = gfxInfo.match(/95th percentile:\s*(\d+)ms/);
      const percentile99 = gfxInfo.match(/99th percentile:\s*(\d+)ms/);

      if (!totalMatch) return null;

      const currentTotal = parseInt(totalMatch[1]);
      const now = Date.now();

      if (this._lastGfxStats && this._lastGfxStatsTime > 0) {
        const frameDiff = currentTotal - this._lastGfxStats.total;
        const timeDiffSec = (now - this._lastGfxStatsTime) / 1000;

        if (frameDiff < 0) {
          this._lastGfxStats = { total: currentTotal };
          this._lastGfxStatsTime = now;
          return null;
        }

        if (frameDiff > 0 && timeDiffSec > 0.1) {
          const fps = Math.round(frameDiff / timeDiffSec);
          this._lastGfxStats = { total: currentTotal };
          this._lastGfxStatsTime = now;

          return {
            fps: Math.min(fps, 120),
            avgFrameTime: fps > 0 ? Math.round(1000 / fps * 100) / 100 : 0,
            maxFrameTime: percentile99 ? parseInt(percentile99[1]) : 0,
            totalFrames: frameDiff,
            jankFrames: jankMatch ? parseInt(jankMatch[1]) : 0,
            jankRate: jankMatch ? parseFloat(jankMatch[2]) : 0,
            percentile95: percentile95 ? parseInt(percentile95[1]) : 0,
            percentile99: percentile99 ? parseInt(percentile99[1]) : 0,
          };
        }
      }

      this._lastGfxStats = { total: currentTotal };
      this._lastGfxStatsTime = now;
      return null;
    } catch {
      return null;
    }
  }

  // 方式7: dumpsys window 帧统计（部分设备支持）
  async _collectFPSFromDumpsysWindow() {
    try {
      const { stdout: windowOut } = await this._execAdb(
        this._adb('shell "dumpsys window 2>/dev/null"')
      );

      // 查找 mFrameStats 或 fps 相关字段
      const fpsMatch = windowOut.match(/mFrameStats.*?fps[=:]\s*([\d.]+)/i)
        || windowOut.match(/fps[=:]\s*([\d.]+)/i)
        || windowOut.match(/frame rate[=:]\s*([\d.]+)/i);

      if (fpsMatch) {
        const fps = parseFloat(fpsMatch[1]);
        if (fps > 0 && fps <= 120) {
          return {
            fps: Math.round(fps),
            avgFrameTime: Math.round(1000 / fps * 100) / 100,
            maxFrameTime: 0,
            totalFrames: 0,
            jankFrames: 0,
            jankRate: 0,
            percentile95: 0,
            percentile99: 0,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  _calcFPSMetrics(frameTimes) {
    const totalFrames = frameTimes.length;
    const jankFrames = frameTimes.filter(t => t > 16.67).length;
    const avgFPS = Math.round(1000 / (frameTimes.reduce((a, b) => a + b, 0) / totalFrames));
    const maxFrameTime = Math.round(Math.max(...frameTimes) * 100) / 100;
    const avgFrameTime = Math.round((frameTimes.reduce((a, b) => a + b, 0) / totalFrames) * 100) / 100;
    const jankRate = Math.round((jankFrames / totalFrames) * 10000) / 100;

    return {
      fps: Math.min(avgFPS, 120),
      avgFrameTime,
      maxFrameTime,
      totalFrames,
      jankFrames,
      jankRate,
      percentile95: this._calcPercentile(frameTimes, 95),
      percentile99: this._calcPercentile(frameTimes, 99),
    };
  }

  _calcPercentile(sortedArr, p) {
    if (sortedArr.length === 0) return 0;
    const arr = [...sortedArr].sort((a, b) => a - b);
    const idx = Math.ceil((p / 100) * arr.length) - 1;
    return Math.round(arr[Math.max(0, idx)] * 100) / 100;
  }

  // 方式8: SurfaceFlinger 全量解析（不依赖 --latency，兼容更多设备）
  async _collectFPSFromSurfaceFlingerFull() {
    try {
      const { stdout } = await this._execAdb(
        this._adb('shell "dumpsys SurfaceFlinger 2>/dev/null"')
      );

      // 解析 presentTime 时间戳，找到最近帧
      // 格式: "presentTime=[timestamp_ns]" 或 "lastFrameTime=[timestamp_ns]"
      const presentMatches = [];
      const presentRe = /[Pp]resent[Tt]ime[=:]\s*(\d+)/g;
      let match;
      while ((match = presentRe.exec(stdout)) !== null) {
        presentMatches.push(parseInt(match[1]));
      }
      // 也尝试 lastFrameTime
      const lastRe = /[Ll]ast[Ff]rame[Tt]ime[=:]\s*(\d+)/g;
      while ((match = lastRe.exec(stdout)) !== null) {
        presentMatches.push(parseInt(match[1]));
      }

      if (presentMatches.length === 0) return null;

      // 取最近的时间戳，计算时间差
      const now = Date.now();
      const recentTimestamps = presentMatches.filter(t => t > 0).sort((a, b) => b - a);

      if (recentTimestamps.length < 2) return null;

      // 计算平均帧间隔
      const intervals = [];
      for (let i = 1; i < Math.min(recentTimestamps.length, 10); i++) {
        const diff = (recentTimestamps[i - 1] - recentTimestamps[i]) / 1_000_000;
        if (diff > 0 && diff < 100) {
          intervals.push(diff);
        }
      }

      if (intervals.length > 0) {
        const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        const fps = Math.round(1000 / avgInterval);
        if (fps > 0 && fps <= 120) {
          return {
            fps,
            avgFrameTime: Math.round(avgInterval * 100) / 100,
            maxFrameTime: Math.round(Math.max(...intervals) * 100) / 100,
            totalFrames: 0,
            jankFrames: intervals.filter(t => t > 16.67).length,
            jankRate: Math.round((intervals.filter(t => t > 16.67).length / intervals.length) * 10000) / 100,
            percentile95: 0,
            percentile99: 0,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  // 方式9: dumpsys activity 帧信息（Android 11+ 部分设备支持）
  async _collectFPSFromActivity() {
    try {
      const { stdout } = await this._execAdb(
        this._adb(`shell "dumpsys activity ${this.packageName} 2>/dev/null"`)
      );

      // 尝试解析窗口帧率
      const fpsMatch = stdout.match(/fps[=:]\s*([\d.]+)/i)
        || stdout.match(/frame[_\s]?rate[=:]\s*([\d.]+)/i)
        || stdout.match(/refresh[_\s]?rate[=:]\s*([\d.]+)/i);

      if (fpsMatch) {
        const fps = parseFloat(fpsMatch[1]);
        if (fps > 0 && fps <= 120) {
          return {
            fps: Math.round(fps),
            avgFrameTime: Math.round(1000 / fps * 100) / 100,
            maxFrameTime: 0,
            totalFrames: 0,
            jankFrames: 0,
            jankRate: 0,
            percentile95: 0,
            percentile99: 0,
          };
        }
      }

      // 尝试解析帧计数
      const frameCountMatch = stdout.match(/mFrameCount[=:]\s*(\d+)/i)
        || stdout.match(/frameCount[=:]\s*(\d+)/i);
      const frameTimeMatch = stdout.match(/mLastFrameDrawnTime[=:]\s*(\d+)/i);

      if (frameCountMatch && frameTimeMatch) {
        const frames = parseInt(frameCountMatch[1]);
        const lastTime = parseInt(frameTimeMatch[1]);
        const now = Date.now();
        if (this._lastActivityFrames > 0 && this._lastActivityTime > 0) {
          const frameDiff = frames - this._lastActivityFrames;
          const timeDiff = (now - this._lastActivityTime) / 1000;
          if (frameDiff > 0 && timeDiff > 0.1) {
            const fps = Math.round(frameDiff / timeDiff);
            this._lastActivityFrames = frames;
            this._lastActivityTime = now;
            if (fps > 0 && fps <= 120) {
              return {
                fps,
                avgFrameTime: Math.round(1000 / fps * 100) / 100,
                maxFrameTime: 0,
                totalFrames: frameDiff,
                jankFrames: 0,
                jankRate: 0,
                percentile95: 0,
                percentile99: 0,
              };
            }
          }
        }
        this._lastActivityFrames = frames;
        this._lastActivityTime = now;
      }

      return null;
    } catch {
      return null;
    }
  }

  // 方式10: GPU 帧计数器（root 设备，从 sysfs 读取 GPU 提交的帧数）
  async _collectFPSFromGPUCounter() {
    try {
      // 高通 Adreno GPU 帧计数器
      const gpuPaths = [
        '/sys/class/kgsl/kgsl-3d0/gputime_busy',
        '/sys/class/kgsl/kgsl-3d0/gpubusy',
        '/sys/kernel/gpu/gpu_busy',
      ];

      let gpuCycles = 0;
      for (const path of gpuPaths) {
        try {
          const { stdout } = await this._execAdb(
            this._adb(`shell "cat ${path} 2>/dev/null"`)
          );
          const parts = stdout.trim().split(/\s+/);
          if (parts.length >= 2) {
            const busy = parseInt(parts[0]);
            const total = parseInt(parts[1]);
            if (total > 0) {
              gpuCycles = busy;
              break;
            }
          } else if (parts.length === 1) {
            const val = parseInt(parts[0]);
            if (!isNaN(val) && val > 0) {
              gpuCycles = val;
              break;
            }
          }
        } catch { /* 继续下一个 */ }
      }

      if (gpuCycles <= 0) return null;

      const now = Date.now();
      if (this._lastGPUFrames > 0 && this._lastGPUFramesTime > 0) {
        const cycleDiff = gpuCycles - this._lastGPUFrames;
        const timeDiff = (now - this._lastGPUFramesTime) / 1000;

        if (cycleDiff > 0 && timeDiff > 0.1) {
          // GPU 周期数转为帧率（粗略估算，约 60Hz 基准）
          const fps = Math.round((cycleDiff / timeDiff) * 0.001);
          this._lastGPUFrames = gpuCycles;
          this._lastGPUFramesTime = now;
          if (fps > 0 && fps <= 120) {
            return {
              fps,
              avgFrameTime: Math.round(1000 / fps * 100) / 100,
              maxFrameTime: 0,
              totalFrames: 0,
              jankFrames: 0,
              jankRate: 0,
              percentile95: 0,
              percentile99: 0,
            };
          }
        }
      }

      this._lastGPUFrames = gpuCycles;
      this._lastGPUFramesTime = now;
      return null;
    } catch {
      return null;
    }
  }

  // --- CPU 采集 ---
  async _collectCPU() {
    try {
      // 方式1: 使用 dumpsys cpuinfo 直接获取进程 CPU（不依赖 grep）
      const { stdout } = await this._execAdb(
        this._adb(`shell dumpsys cpuinfo ${this.packageName}`)
      );
      // 查找包含包名的行，格式如: "  25% 12345/com.example.app:  ..."
      const lines = stdout.split('\n');
      let cpuUsage = 0;
      for (const line of lines) {
        if (line.includes(this.packageName)) {
          const match = line.match(/([\d.]+)%/);
          if (match) {
            const val = parseFloat(match[1]);
            if (val > cpuUsage) cpuUsage = val;
          }
        }
      }

      // 方式2: 如果 dumpsys cpuinfo 没找到，尝试 top 命令
      if (cpuUsage === 0) {
        try {
          const { stdout: topOut } = await this._execAdb(
            this._adb(`shell "top -n 1 -d 0.5 -b 2>/dev/null"`)
          );
          const topLines = topOut.split('\n');
          for (const line of topLines) {
            if (line.includes(this.packageName)) {
              const parts = line.trim().split(/\s+/);
              if (parts.length >= 9) {
                const topCpu = parseFloat(parts[8].replace('%', ''));
                if (!isNaN(topCpu)) {
                  cpuUsage = Math.round(topCpu * 100) / 100;
                }
              }
            }
          }
        } catch {
          // top 命令失败，忽略
        }
      }

      // 获取系统核心数，用于归一化 CPU（dumpsys/top 返回的是单核百分比）
      const cores = await this._getSystemCoreUsage();
      const coreCount = cores.length || 1;
      const appCpu = Math.round((cpuUsage / coreCount) * 100) / 100;

      // 全局 CPU：所有核心使用率的平均值
      const coresWithUsage = cores.filter(c => c.usage > 0);
      const systemCpu = coresWithUsage.length > 0
        ? Math.round((coresWithUsage.reduce((a, b) => a + b.usage, 0) / coresWithUsage.length) * 100) / 100
        : 0;

      return {
        app: appCpu,
        system: systemCpu,
        total: appCpu,        // 保留 total 兼容旧代码
        rawTotal: cpuUsage,
        coreCount,
        cores,
      };
    } catch {
      return { app: 0, system: 0, total: 0, rawTotal: 0, coreCount: 0, cores: [] };
    }
  }

  // 获取系统整体 CPU 核心使用率（非目标进程）
  async _getSystemCoreUsage() {
    try {
      const { stdout } = await execAsync(this._adb('shell cat /proc/stat'));
      const lines = stdout.split('\n').filter(l => l.startsWith('cpu'));
      const cores = [];
      for (let i = 0; i < Math.min(lines.length, 8); i++) {
        const parts = lines[i].trim().split(/\s+/);
        if (parts.length >= 5) {
          const user = parseInt(parts[1]) || 0;
          const nice = parseInt(parts[2]) || 0;
          const system = parseInt(parts[3]) || 0;
          const idle = parseInt(parts[4]) || 0;
          const total = user + nice + system + idle;
          const usage = total > 0 ? Math.round(((user + nice + system) / total) * 10000) / 100 : 0;
          cores.push({ core: i, usage, freq: 0 });
        }
      }
      return cores;
    } catch {
      return [];
    }
  }

  // --- GPU 采集 ---
  // 缓存上次帧时间用于 GPU 估算
  _lastFrameTimeForGPU = 0;

  async _collectGPU() {
    try {
      const results = { usage: 0, freq: 0, vendor: '' };

      // 方式1: sysfs — Qualcomm Adreno（多路径）
      const adrenoPaths = [
        { busy: '/sys/class/kgsl/kgsl-3d0/gpubusy', clk: '/sys/class/kgsl/kgsl-3d0/gpuclk' },
        { busy: '/sys/class/kgsl/kgsl-3d0/gpu_busy_percentage', clk: '/sys/class/kgsl/kgsl-3d0/max_gpuclk' },
        { busy: '/sys/class/devfreq/soc:qcom,kgsl-3d0/load', clk: '' },
        { busy: '/sys/kernel/gpu/gpu_busy', clk: '' },
        { busy: '/sys/kernel/gpu/gpu_utilization', clk: '' },
      ];

      for (const { busy, clk } of adrenoPaths) {
        if (busy) {
          const busyOut = await this._adbShellNoError(`cat ${busy}`);
          if (busyOut.trim()) {
            const parts = busyOut.trim().split(/\s+/);
            if (parts.length >= 2) {
              const b = parseInt(parts[0]);
              const t = parseInt(parts[1]);
              if (t > 0) {
                results.usage = Math.round((b / t) * 10000) / 100;
                results.vendor = 'Qualcomm Adreno';
                results._gpuMethod = 'sysfs';
                break;
              }
            }
            const single = parseInt(parts[0]);
            if (!isNaN(single) && single >= 0 && single <= 100) {
              results.usage = single;
              results.vendor = 'Qualcomm Adreno';
              results._gpuMethod = 'sysfs';
              break;
            }
          }
        }
        if (clk && results.freq === 0) {
          const clkOut = await this._adbShellNoError(`cat ${clk}`);
          if (clkOut.trim()) {
            results.freq = parseInt(clkOut.trim()) / 1_000_000;
            if (!results.vendor) results.vendor = 'Qualcomm Adreno';
          }
        }
      }

      // 单独再试 clk 路径
      if (results.freq === 0) {
        const clkOut = await this._adbShellNoError(
          'cat /sys/class/kgsl/kgsl-3d0/gpuclk'
        );
        if (clkOut.trim()) {
          results.freq = parseInt(clkOut.trim()) / 1_000_000;
          if (!results.vendor) results.vendor = 'Qualcomm Adreno';
        }
      }

      // 方式2: ARM Mali — 广泛匹配多个路径（联发科/海思/三星等）
      if (!results.vendor || results.usage === 0) {
        const maliLoad = await this._findGPUDevfreqLoad();
        if (maliLoad > 0) {
          results.usage = maliLoad;
          results.vendor = results.vendor || 'ARM Mali';
          results._gpuMethod = 'sysfs';
        }
      }

      // 方式3: Mali utilization 直接路径
      if (!results._gpuMethod) {
        const maliPaths = [
          '/sys/class/misc/mali0/device/utilization',
          '/sys/class/misc/mali0/device/core_utilization',
          '/sys/kernel/gpu/gpu_utilization',
          '/sys/kernel/gpu/gpu_busy',
        ];
        for (const path of maliPaths) {
          const val = await this._adbShellNoError(`cat ${path}`);
          if (val.trim()) {
            const num = parseInt(val.trim());
            if (!isNaN(num) && num >= 0 && num <= 100) {
              results.usage = num;
              results.vendor = results.vendor || 'ARM Mali';
              results._gpuMethod = 'sysfs';
              break;
            }
          }
        }
      }

      // 方式4: 通用 /sys/class/devfreq 路径
      if (!results._gpuMethod) {
        const devfreq = await this._adbShellNoError(
          'cat /sys/class/devfreq/*/load'
        );
        if (devfreq.trim()) {
          const parts = devfreq.trim().split('@');
          const load = parseInt(parts[0]);
          if (!isNaN(load) && load >= 0 && load <= 100) {
            results.usage = load;
            results.vendor = results.vendor || 'GPU';
            results._gpuMethod = 'sysfs';
          }
        }
      }

      // 方式5: 通过 dumpsys gfxinfo 获取 GPU 使用率
      if (!results._gpuMethod) {
        try {
          const { stdout: gfxInfo } = await this._execAdb(
            this._adb(`shell "dumpsys gfxinfo ${this.packageName} 2>/dev/null"`)
          );
          const gpuMatch = gfxInfo.match(/GPU utilization:\s*([\d.]+)%/);
          if (gpuMatch) {
            results.usage = parseFloat(gpuMatch[1]);
            results.vendor = results.vendor || 'GPU';
            results._gpuMethod = 'gfxinfo';
          }
        } catch { /* 忽略 */ }
      }

      // 方式6: 内核调试接口
      if (!results._gpuMethod) {
        const debugPaths = [
          '/sys/kernel/debug/dri/0/gpu_usage',
          '/sys/kernel/debug/gc/idle',
          '/sys/kernel/debug/mali/gpu_utilisation',
        ];
        for (const path of debugPaths) {
          try {
            const { stdout } = await execAsync(
              this._adb(`shell cat ${path}`)
            );
            if (stdout.trim()) {
              const val = parseInt(stdout.trim());
              if (!isNaN(val) && val >= 0 && val <= 100) {
                results.usage = val;
                results.vendor = results.vendor || 'GPU';
                results._gpuMethod = 'sysfs';
                break;
              }
            }
          } catch { /* 忽略 */ }
        }
      }

      // 方式7: 非 root — dumpsys SurfaceFlinger GPU 合成信息估算
      if (!results._gpuMethod) {
        const sfGpu = await this._collectGPUFromSurfaceFlinger();
        if (sfGpu > 0) {
          results.usage = sfGpu;
          results.vendor = results.vendor || 'GPU';
          results._gpuMethod = 'surfaceflinger';
        }
      }

      // 方式8: 兜底 — 帧时间反推 GPU 负载
      if (!results._gpuMethod) {
        const estimated = this._estimateGPUFromFrameTime();
        if (estimated > 0) {
          results.usage = estimated;
          results.vendor = results.vendor || 'GPU';
          results._gpuMethod = 'estimated';
        }
      }

      return results;
    } catch {
      return { usage: 0, freq: 0, vendor: '' };
    }
  }

  // 从 dumpsys SurfaceFlinger 提取 GPU 合成信息估算负载
  async _collectGPUFromSurfaceFlinger() {
    try {
      const { stdout: sf } = await this._execAdb(
        this._adb('shell "dumpsys SurfaceFlinger 2>/dev/null"')
      );

      // 尝试匹配 GPU 合成时间占比
      // 格式: "GPU composition time: Xms" 或 "compositionTime: X"
      const timeMatch = sf.match(/GPU\s+composition\s*(?:time)?[=:]\s*([\d.]+)\s*ms?/i)
        || sf.match(/compositionTime[=:]\s*([\d.]+)/i);

      // 尝试匹配 GPU 负载百分比
      const loadMatch = sf.match(/GPU\s*(?:load|usage|utilization)[=:]\s*([\d.]+)\s*%/i);

      if (loadMatch) {
        const val = parseFloat(loadMatch[1]);
        if (!isNaN(val) && val >= 0 && val <= 100) return val;
      }

      if (timeMatch) {
        const val = parseFloat(timeMatch[1]);
        // 16.67ms 是 60fps 的帧预算，超过即 GPU 高负载
        if (!isNaN(val) && val > 0) {
          const ratio = Math.min(100, (val / 16.67) * 100);
          return Math.round(ratio * 100) / 100;
        }
      }

      return 0;
    } catch {
      return 0;
    }
  }

  // 帧时间兜底估算 GPU 负载
  _estimateGPUFromFrameTime() {
    if (this._lastFrameTimeForGPU <= 0) return 0;
    // 60fps 帧预算 16.67ms，超过部分可能由 GPU 瓶颈导致
    const budget = 16.67;
    const excess = Math.max(0, this._lastFrameTimeForGPU - budget);
    const usage = Math.min(100, Math.round((excess / budget) * 100));
    return usage;
  }

  // 遍历 /sys/class/devfreq/ 找到 GPU 设备的负载
  async _findGPUDevfreqLoad() {
    try {
      const { stdout: lsOut } = await execAsync(
        this._adb('shell "ls /sys/class/devfreq/ 2>/dev/null"')
      );
      const devices = lsOut.split('\n').filter(l => l.trim());

      const gpuKeywords = [
        'gpu', 'mali', 'kgsl', 'gc', 'gpufreq', 'g3d',
        'mtk', 'dvfsrc',           // 联发科
        'ff300000', 'e82c0000',    // 海思 Kirin
        '11800000', '13000000',    // 三星/联发科
        'soc:qcom',                // 高通
      ];

      for (const dev of devices) {
        const devLower = dev.trim().toLowerCase();
        if (gpuKeywords.some(k => devLower.includes(k))) {
          try {
            const { stdout: loadOut } = await execAsync(
              this._adb(`shell "cat /sys/class/devfreq/${dev.trim()}/load 2>/dev/null"`)
            );
            if (loadOut.trim()) {
              const parts = loadOut.trim().split('@');
              const load = parseInt(parts[0]);
              if (!isNaN(load) && load >= 0 && load <= 100) {
                return load;
              }
            }
          } catch { /* 继续下一个 */ }
        }
      }
      return 0;
    } catch {
      return 0;
    }
  }

  // --- 内存采集 ---
  async _collectMemory() {
    try {
      const { stdout } = await execAsync(
        this._adb(`shell dumpsys meminfo ${this.packageName}`)
      );

      const pssMatch = stdout.match(/TOTAL PSS:\s*(\d+)/);
      const rssMatch = stdout.match(/TOTAL RSS:\s*(\d+)/);
      const nativeMatch = stdout.match(/Native Heap:\s*(\d+)/);
      const dalvikMatch = stdout.match(/Dalvik Heap:\s*(\d+)/);

      const pssMB = pssMatch ? Math.round((parseInt(pssMatch[1]) / 1024) * 100) / 100 : 0;
      const rssMB = rssMatch ? Math.round((parseInt(rssMatch[1]) / 1024) * 100) / 100 : 0;
      const nativeMB = nativeMatch ? Math.round((parseInt(nativeMatch[1]) / 1024) * 100) / 100 : 0;
      const dalvikMB = dalvikMatch ? Math.round((parseInt(dalvikMatch[1]) / 1024) * 100) / 100 : 0;

      const { stdout: memInfo } = await execAsync(this._adb('shell cat /proc/meminfo'));
      const totalMemMatch = memInfo.match(/MemTotal:\s*(\d+)/);
      const availMemMatch = memInfo.match(/MemAvailable:\s*(\d+)/);
      const totalMem = totalMemMatch ? Math.round(parseInt(totalMemMatch[1]) / 1024) : 0;
      const availMem = availMemMatch ? Math.round(parseInt(availMemMatch[1]) / 1024) : 0;

      return {
        pss: pssMB,
        rss: rssMB,
        nativeHeap: nativeMB,
        dalvikHeap: dalvikMB,
        systemTotal: totalMem,
        systemAvail: availMem,
        systemUsage: totalMem > 0 ? Math.round(((totalMem - availMem) / totalMem) * 10000) / 100 : 0,
      };
    } catch {
      return { pss: 0, rss: 0, nativeHeap: 0, dalvikHeap: 0, systemTotal: 0, systemAvail: 0, systemUsage: 0 };
    }
  }

  // --- 温度采集 ---
  async _collectTemperature() {
    try {
      const results = { cpu: 0, gpu: 0, battery: 0, thermalZones: [] };

      // 方式1: 读取 thermal_zone 温度（优先匹配 CPU/GPU 类型）
      const cpuTemp = await this._readThermalZoneByType(['cpu', 'tsens', 'soc', 'ddr', 'xo_therm', 'quiet_therm']);
      const gpuTemp = await this._readThermalZoneByType(['gpu', 'graphics', 'mali', 'kgsl', 'adreno']);

      if (cpuTemp > 0) results.cpu = cpuTemp;
      if (gpuTemp > 0) results.gpu = gpuTemp;

      // 方式2: 通用 thermal_zone 读取（兜底）
      if (results.cpu === 0) {
        const thermal = await this._adbShellNoError(
          'cat /sys/class/thermal/thermal_zone*/temp'
        );
        const temps = thermal.split('\n').filter(t => t.trim());
        if (temps.length > 0) {
          results.thermalZones = temps.map((t, i) => ({
            zone: i,
            temp: Math.round(parseInt(t.trim()) / 10) / 100,
          }));
          const validTemps = results.thermalZones.filter(t => t.temp > 0 && t.temp < 150);
          if (validTemps.length > 0) {
            // 取最高温度作为 CPU 温度（更接近实际芯片温度）
            const maxTemp = Math.max(...validTemps.map(t => t.temp));
            results.cpu = Math.round(maxTemp * 100) / 100;
          }
        }
      }

      // 方式3: dumpsys thermalservice（Android 热服务）
      if (results.cpu === 0) {
        try {
          const { stdout: thermalService } = await this._execAdb(
            this._adb('shell "dumpsys thermalservice 2>/dev/null"')
          );
          const tempMatches = thermalService.matchAll(/type=(\S+).*?temperature[=:](\d+)/gi);
          const temps = [];
          for (const m of tempMatches) {
            const val = parseInt(m[2]) / 10;
            if (val > 0 && val < 150) {
              temps.push(val);
              if (m[1].toLowerCase().includes('cpu')) results.cpu = val;
              if (m[1].toLowerCase().includes('gpu')) results.gpu = val;
            }
          }
          if (results.cpu === 0 && temps.length > 0) {
            results.cpu = Math.round(Math.max(...temps) * 100) / 100;
          }
        } catch { /* 忽略 */ }
      }

      // 方式4: battery 温度（始终可用）
      const { stdout: battery } = await execAsync(this._adb('shell dumpsys battery'));
      const tempMatch = battery.match(/temperature:\s*(\d+)/);
      if (tempMatch) {
        results.battery = parseInt(tempMatch[1]) / 10;
      }

      // 兜底：芯片温度读不到时，直接用电池温度
      if (results.cpu === 0 && results.battery > 0) {
        results.cpu = results.battery;
      }

      return results;
    } catch {
      return { cpu: 0, gpu: 0, battery: 0, thermalZones: [] };
    }
  }

  // 尝试匹配特定类型的 thermal_zone 并读取温度（批量读取优化版）
  async _readThermalZoneByType(types) {
    try {
      const lowerTypes = types.map(t => t.toLowerCase());

      // 一次性读取所有 zone 的 type 和 temp（2 次 ADB 调用）
      const { stdout: typesOut } = await execAsync(
        this._adb('shell "for f in /sys/class/thermal/thermal_zone*/type 2>/dev/null; do echo -n \\"$f= \\"; cat \\"$f\\" 2>/dev/null; done"')
      );
      const { stdout: tempsOut } = await execAsync(
        this._adb('shell "for f in /sys/class/thermal/thermal_zone*/temp 2>/dev/null; do echo -n \\"$f= \\"; cat \\"$f\\" 2>/dev/null; done"')
      );

      // 解析 type，找到匹配的 zone 索引
      const typeLines = typesOut.split('\n').filter(l => l.includes('='));
      const matchedIndices = new Set();
      for (const line of typeLines) {
        const match = line.match(/thermal_zone(\d+)\/type=\s*(.+)/);
        if (match) {
          const idx = parseInt(match[1]);
          const typeVal = match[2].trim().toLowerCase();
          if (lowerTypes.some(t => typeVal.includes(t))) {
            matchedIndices.add(idx);
          }
        }
      }

      if (matchedIndices.size === 0) return 0;

      // 解析 temp，读取匹配 zone 的温度
      const tempLines = tempsOut.split('\n').filter(l => l.includes('='));
      const temps = [];
      for (const line of tempLines) {
        const match = line.match(/thermal_zone(\d+)\/temp=\s*(\d+)/);
        if (match && matchedIndices.has(parseInt(match[1]))) {
          const val = parseInt(match[2]) / 1000;
          if (val > 0 && val < 150) temps.push(val);
        }
      }

      if (temps.length > 0) {
        return Math.round(Math.max(...temps) * 100) / 100;
      }
      return 0;
    } catch {
      return 0;
    }
  }

  // --- 电量采集 ---
  async _collectBattery() {
    try {
      const { stdout } = await execAsync(this._adb('shell dumpsys battery'));
      const levelMatch = stdout.match(/level:\s*(\d+)/);
      const voltageMatch = stdout.match(/voltage:\s*(\d+)/);
      const currentMatch = stdout.match(/current\s+now:\s*(-?\d+)/);
      const statusMatch = stdout.match(/status:\s*(\d+)/);

      let current = 0;
      if (currentMatch) {
        current = parseInt(currentMatch[1]) / 1000;
      }

      const statusMap = { 1: '未知', 2: '充电中', 3: '放电中', 4: '未充电', 5: '已充满' };
      const status = statusMatch ? statusMap[statusMatch[1]] || '未知' : '未知';

      return {
        level: levelMatch ? parseInt(levelMatch[1]) : 0,
        voltage: voltageMatch ? parseInt(voltageMatch[1]) / 1000 : 0,
        current,
        power: Math.round(Math.abs(current) * (voltageMatch ? parseInt(voltageMatch[1]) / 1000 : 4)) * 100 / 100,
        status,
      };
    } catch {
      return { level: 0, voltage: 0, current: 0, power: 0, status: '未知' };
    }
  }

  // --- 网络延迟采集 ---
  async _collectNetwork() {
    try {
      const target = '114.114.114.114';  // 单一目标，减少延迟

      try {
        const { stdout } = await execAsync(
          this._adb(`shell ping -c 1 -W 1 ${target}`)
        );
        const timeMatch = stdout.match(/time=([\d.]+)\s*ms/);
        const lossMatch = stdout.match(/(\d+)% packet loss/);
        const loss = lossMatch ? parseInt(lossMatch[1]) : 0;

        const networkType = await this._getNetworkType();

        if (timeMatch) {
          const latency = parseFloat(timeMatch[1]);
          return {
            latency: Math.round(latency * 100) / 100,
            packetLoss: loss,
            networkType,
          };
        }
        return { latency: -1, packetLoss: loss, networkType };
      } catch {
        const networkType = await this._getNetworkType();
        return { latency: -1, packetLoss: 100, networkType };
      }
    } catch {
      return { latency: -1, packetLoss: 100, networkType: '未知' };
    }
  }

  async _getNetworkType() {
    try {
      const { stdout } = await this._execAdb(
        this._adb('shell "dumpsys connectivity 2>/dev/null | grep NetworkAgentInfo"')
      );
      if (stdout.includes('WIFI')) return 'WiFi';
      if (stdout.includes('MOBILE')) return '移动网络';
      if (stdout.includes('ETHERNET')) return '以太网';
      return '未知';
    } catch {
      return '未知';
    }
  }

  // --- 主采集循环 ---
  // 设备能力检测（启动时执行一次）
  async _collectDeviceCapabilities() {
    if (this._deviceCapabilities) return this._deviceCapabilities;

    const caps = {
      gpuVendor: '',
      gpuModel: '',
      deviceRooted: false,
      hasSysfsGPU: false,
      androidVersion: '',
    };

    try {
      // 检测 GPU 型号
      const { stdout: glRenderer } = await this._execAdb(
        this._adb('shell "dumpsys SurfaceFlinger 2>/dev/null | grep -i GLES | head -1"')
      ).catch(() => ({ stdout: '' }));
      if (glRenderer.trim()) {
        const match = glRenderer.match(/GLES:\s*(.+)/i) || glRenderer.match(/renderer:\s*(.+)/i);
        if (match) caps.gpuModel = match[1].trim();
      }

      // 通过 getprop 获取 GPU 信息
      try {
        const { stdout: gpuProp } = await execAsync(
          this._adb('shell "getprop ro.hardware 2>/dev/null"')
        );
        if (gpuProp.trim()) caps.gpuModel = caps.gpuModel || gpuProp.trim();
      } catch {}

      // 检测 GPU 厂商
      const gpuLower = caps.gpuModel.toLowerCase();
      if (gpuLower.includes('adreno')) caps.gpuVendor = 'Qualcomm Adreno';
      else if (gpuLower.includes('mali')) caps.gpuVendor = 'ARM Mali';
      else if (gpuLower.includes('powervr')) caps.gpuVendor = 'PowerVR';
      else if (gpuLower.includes('tegra')) caps.gpuVendor = 'NVIDIA Tegra';
      else if (caps.gpuModel) caps.gpuVendor = caps.gpuModel;

      // 检测 root 状态
      try {
        await execAsync(this._adb('shell "su -c id 2>/dev/null"'));
        caps.deviceRooted = true;
      } catch {
        caps.deviceRooted = false;
      }

      // 检测 sysfs GPU 路径是否可用
      try {
        await execAsync(
          this._adb('shell "test -r /sys/class/kgsl/kgsl-3d0/gpubusy 2>/dev/null && echo ok || echo fail"')
        );
        caps.hasSysfsGPU = true;
      } catch {
        try {
          await execAsync(
            this._adb('shell "test -r /sys/class/misc/mali0/device/utilization 2>/dev/null && echo ok || echo fail"')
          );
          caps.hasSysfsGPU = true;
        } catch {
          caps.hasSysfsGPU = false;
        }
      }

      // Android 版本
      try {
        const { stdout: sdk } = await execAsync(
          this._adb('shell "getprop ro.build.version.release 2>/dev/null"')
        );
        caps.androidVersion = sdk.trim();
      } catch {}

      this._deviceCapabilities = caps;
      console.log('[设备能力]', JSON.stringify(caps));
    } catch {
      this._deviceCapabilities = caps;
    }

    return caps;
  }

  async collectOnce() {
    const [fps, cpu, gpu, memory, temperature, battery, network] = await Promise.all([
      this._collectFPS(),
      this._collectCPU(),
      this._collectGPU(),
      this._collectMemory(),
      this._collectTemperature(),
      this._collectBattery(),
      this._collectNetwork(),
    ]);

    // 缓存帧时间用于 GPU 估算
    if (fps && fps.avgFrameTime > 0) {
      this._lastFrameTimeForGPU = fps.avgFrameTime;
    }

    return {
      timestamp: Date.now(),
      time: new Date().toISOString(),
      fps,
      cpu,
      gpu,
      memory,
      temperature,
      battery,
      network,
      _meta: {
        fpsMethod: fps?._fpsMethod || 'none',
        gpuMethod: gpu?._gpuMethod || 'none',
        deviceRooted: this._deviceCapabilities?.deviceRooted || false,
        gpuVendor: this._deviceCapabilities?.gpuVendor || '',
      },
    };
  }

  startCollecting(packageName, callback, intervalMs = 1000, durationMs = 0) {
    if (this.isCollecting) return false;
    this.packageName = packageName;
    this.isCollecting = true;
    this.intervalMs = intervalMs;
    this.dataCallback = callback;
    this._lastFpsValue = null;
    this._fpsNullCount = 0;
    this._collectCount = 0;

    // 启动时检测设备能力
    this._collectDeviceCapabilities();
    // 启动 FPS 方法发现
    this._initFPSMethodStates();

    this._runCollection();
    this._scheduleNext();

    // 定时自动停止
    if (durationMs > 0) {
      this._stopTimer = setTimeout(() => {
        this.stopCollecting();
      }, durationMs);
    }
    return true;
  }

  async _runCollection() {
    if (!this.isCollecting || this._collecting) return false;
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
    return true;
  }

  // 链式调度：上一个采集周期结束后，延迟剩余时间再启动下一个
  _scheduleNext(delay) {
    if (!this.isCollecting) return;
    const actualDelay = delay ?? this.intervalMs;
    this._nextTimer = setTimeout(async () => {
      const startTime = Date.now();
      await this._runCollection();
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(100, this.intervalMs - elapsed);
      this._scheduleNext(remaining);
    }, actualDelay);
  }

  stopCollecting() {
    this.isCollecting = false;
    this.packageName = '';
    this.deviceId = '';           // 清除设备指定，避免设备切换后使用失效的序列号
    this._lastTotalFrames = 0;
    this._lastFpsTimestamp = 0;
    this._lastGfxStats = null;
    this._lastGfxStatsTime = 0;
    this._lastFrameTimeForGPU = 0;
    this._lastFpsValue = null;
    this._fpsNullCount = 0;
    this._isUnityGame = false;
    this._lastSfSurface = '';
    this._lastGPUFrames = 0;
    this._lastGPUFramesTime = 0;
    this._lastActivityFrames = 0;
    this._lastActivityTime = 0;

    // 重置 FPS 方法自适应选择状态
    this._fpsDiscoveryPhase = true;
    this._fpsDiscoveryRound = 0;
    this._fpsMethodStates = {};
    this._fpsMethodFailCounts = {};
    this._fpsDiscoveryResults = {};

    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this._nextTimer) {
      clearTimeout(this._nextTimer);
      this._nextTimer = null;
    }
    if (this._stopTimer) {
      clearTimeout(this._stopTimer);
      this._stopTimer = null;
    }
    if (this._onStopped) {
      this._onStopped();
      this._onStopped = null;
    }
  }

  getStatus() {
    return {
      isCollecting: this.isCollecting,
      packageName: this.packageName,
      deviceId: this.deviceId,
      intervalMs: this.intervalMs,
    };
  }

  // 重启 ADB 服务器（kill-server + start-server）
  async restartADBServer() {
    try {
      await execAsync('adb kill-server', { timeout: 5000 });
      await new Promise(r => setTimeout(r, 1000));
      const { stdout } = await execAsync('adb start-server', { timeout: 10000 });
      return { success: true, message: 'ADB 服务器已重启', detail: stdout.trim() };
    } catch (err) {
      return { success: false, message: 'ADB 服务器重启失败', detail: err.message };
    }
  }
}

module.exports = ADBCollector;