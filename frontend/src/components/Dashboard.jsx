import { useState, useEffect, useRef } from 'react';
import { Cpu, Gauge, HardDrive, Thermometer, Battery, Wifi, Activity, TrendingUp, TrendingDown, Minus, Zap, Square, Smartphone, AlertTriangle, Monitor } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import './Dashboard.css';

function MetricCard({ icon: Icon, label, value, unit, trend, color, subtitle, glowColor }) {
  return (
    <div className="metric-card glass-panel" style={{ '--glow': glowColor }}>
      <div className="metric-card-header">
        <div className="metric-card-icon" style={{ color }}>
          <Icon size={20} />
        </div>
        <div className="metric-card-trend">
          {trend > 0 ? <TrendingUp size={14} color="#ff4466" /> :
           trend < 0 ? <TrendingDown size={14} color="#00ff88" /> :
           <Minus size={14} color="#8888aa" />}
        </div>
      </div>
      <div className="metric-card-value" style={{ color }}>
        <span className="metric-number">{value ?? '--'}</span>
        <span className="metric-unit">{unit}</span>
      </div>
      <div className="metric-card-label">{label}</div>
      {subtitle && <div className="metric-card-subtitle">{subtitle}</div>}
    </div>
  );
}

function MiniChart({ data, dataKey, color, height = 80 }) {
  if (!data || data.length === 0) return null;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id={`grad-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.4} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area type="monotone" dataKey={dataKey} stroke={color} strokeWidth={2} fill={`url(#grad-${dataKey})`} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export default function Dashboard({ currentData, isCollecting, sessionId, deviceInfo, isMonitoring, setIsMonitoring, monitorPackageName, setMonitorPackageName }) {
  const [history, setHistory] = useState([]);
  const [devices, setDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState('');
  const [deviceInfoLocal, setDeviceInfoLocal] = useState(null);
  const [error, setError] = useState('');
  const MAX_HISTORY = 60;
  const initialLoadRef = useRef(true);
  const autoStartTimerRef = useRef(null);

  useEffect(() => {
    loadDevices();
    syncStatus();
  }, []);

  const syncStatus = async () => {
    try {
      const res = await fetch('/api/collect/status');
      if (!res.ok) return;
      const data = await res.json();
      if (data.isCollecting) {
        setIsMonitoring(true);
        if (data.packageName) {
          setMonitorPackageName(data.packageName);
          localStorage.setItem('dashboard_packageName', data.packageName);
        }
      }
    } catch {}
  };

  // 包名变化时同步到 localStorage
  const handlePackageNameChange = (value) => {
    setMonitorPackageName(value);
    localStorage.setItem('dashboard_packageName', value);
  };

  // 自动开始监控：当用户输入包名时，延迟 600ms 自动启动
  useEffect(() => {
    if (initialLoadRef.current) {
      initialLoadRef.current = false;
      return;
    }
    if (autoStartTimerRef.current) {
      clearTimeout(autoStartTimerRef.current);
    }
    if (monitorPackageName.trim() && !isMonitoring && !isCollecting) {
      autoStartTimerRef.current = setTimeout(() => {
        startMonitor();
      }, 600);
    }
    return () => {
      if (autoStartTimerRef.current) {
        clearTimeout(autoStartTimerRef.current);
      }
    };
  }, [monitorPackageName]);

  // 从采集页面或监控页面收到数据时更新历史
  useEffect(() => {
    if (currentData) {
      setHistory(prev => {
        const next = [...prev, {
          time: prev.length,
          fps: currentData.fps?.fps || 0,
          sysCpu: currentData.cpu?.system || 0,
          appCpu: currentData.cpu?.app || 0,
          gpu: currentData.gpu?.usage || 0,
          memory: currentData.memory?.systemUsage || 0,
          temperature: currentData.temperature?.cpu || 0,
          battery: currentData.battery?.level || 0,
          network: currentData.network?.latency || 0,
          jankRate: currentData.fps?.jankRate || 0,
        }];
        return next.length > MAX_HISTORY ? next.slice(-MAX_HISTORY) : next;
      });
    }
  }, [currentData]);

  // 停止采集/监控时清空历史
  useEffect(() => {
    if (!isCollecting && !isMonitoring) setHistory([]);
  }, [isCollecting, isMonitoring]);

  const loadDevices = async () => {
    try {
      const res = await fetch('/api/adb/devices');
      if (!res.ok) throw new Error('无法获取设备');
      const data = await res.json();
      setDevices(data.devices || []);
      if (data.deviceInfo) setDeviceInfoLocal(data.deviceInfo);
    } catch (err) {
      setError(err.message || '无法获取设备列表，请检查后端服务');
    }
  };

  const startMonitor = async () => {
    if (!monitorPackageName.trim()) {
      setError('请输入游戏包名');
      return;
    }
    setError('');
    setHistory([]);

    try {
      const res = await fetch('/api/monitor/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageName: monitorPackageName.trim(),
          deviceId: selectedDevice || undefined,
          intervalMs: 1000,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || '启动失败');
      }
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        return;
      }
      if (data.deviceInfo) setDeviceInfoLocal(data.deviceInfo);
      setIsMonitoring(true);
    } catch (err) {
      setError(err.message || '启动监控失败，请检查后端服务');
    }
  };

  const stopMonitor = async () => {
    try {
      await fetch('/api/monitor/stop', { method: 'POST' });
    } catch {}
    setIsMonitoring(false);
  };

  const showDeviceSelect = devices.length > 1;
  const isActive = isCollecting || isMonitoring;

  const d = currentData;
  const fps = d?.fps?.fps || 0;
  const fpsColor = fps >= 55 ? '#00ff88' : fps >= 30 ? '#ffcc00' : '#ff4466';

  return (
    <div className="dashboard">
      {/* 控制面板 */}
      <div className="dashboard-control glass-panel">
        <div className="control-row">
          <div className="control-group">
            <label className="control-label">游戏包名</label>
            <input
              className="cyber-input"
              value={monitorPackageName}
              onChange={e => handlePackageNameChange(e.target.value)}
              placeholder="例如: com.tencent.tmgp.sgame"
              disabled={isMonitoring || isCollecting}
            />
          </div>

          {showDeviceSelect && (
            <div className="control-group">
              <label className="control-label">
                <Smartphone size={12} /> 目标设备
              </label>
              <select
                className="cyber-input"
                value={selectedDevice}
                onChange={e => setSelectedDevice(e.target.value)}
                disabled={isMonitoring || isCollecting}
              >
                <option value="">自动选择</option>
                {devices.map(dev => (
                  <option key={dev.id} value={dev.id}>
                    {dev.isWireless ? '无线 ' : 'USB '}{dev.id}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="control-group control-actions">
            {isMonitoring ? (
              <button className="cyber-button danger" onClick={stopMonitor}>
                <Square size={16} /> 停止监控
              </button>
            ) : isCollecting ? (
              <span className="monitor-hint">采集进行中，数据来自实时采集页面</span>
            ) : (
              <span className="monitor-hint">输入包名自动开始监控</span>
            )}
          </div>
        </div>

        {deviceInfoLocal && (
          <div className="device-info-bar">
            <div className="device-info-item">
              <Monitor size={14} />
              <span>{deviceInfoLocal.brand} {deviceInfoLocal.model}</span>
            </div>
            <div className="device-info-item">
              <span>Android {deviceInfoLocal.androidVersion}</span>
            </div>
            {isActive && (
              <div className="device-info-item">
                <div className="monitor-pulse" />
                <span>{isMonitoring ? '监控中' : '采集中'} | {history.length} 个数据点</span>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="error-bar">
            <AlertTriangle size={14} />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* 状态横幅 */}
      {!isActive && (
        <div className="dashboard-banner glass-panel">
          <div className="banner-content">
            <Activity size={24} color="#00f0ff" />
            <div>
              <h3>系统就绪</h3>
              <p>输入游戏包名即可自动开始监控，或前往"实时采集"页面进行完整数据采集</p>
            </div>
          </div>
        </div>
      )}

      {isCollecting && (
        <div className="dashboard-banner glass-panel collecting">
          <div className="banner-content">
            <div className="banner-pulse" />
            <div>
              <h3>正在采集数据</h3>
              <p>会话 {sessionId} | 已采集 {history.length} 个数据点</p>
            </div>
          </div>
        </div>
      )}

      {/* 实时指标卡片 */}
      <div className="metrics-grid">
        <MetricCard
          icon={Gauge} label="FPS 帧率" value={fps} unit="fps"
          trend={history.length >= 2 ? history[history.length-1]?.fps - history[history.length-2]?.fps : 0}
          color={fpsColor} glowColor={fpsColor}
          subtitle={d?.fps ? `${d.fps.jankRate}% 卡顿` : ''}
        />
        <MetricCard
          icon={Monitor} label="全局 CPU" value={d?.cpu?.system ?? '--'} unit="%"
          trend={history.length >= 2 ? (history[history.length-1]?.sysCpu || 0) - (history[history.length-2]?.sysCpu || 0) : 0}
          color="#3b82f6" glowColor="#3b82f6"
        />
        <MetricCard
          icon={Cpu} label="应用 CPU" value={d?.cpu?.app ?? '--'} unit="%"
          trend={history.length >= 2 ? (history[history.length-1]?.appCpu || 0) - (history[history.length-2]?.appCpu || 0) : 0}
          color="#60a5fa" glowColor="#60a5fa"
          subtitle={d?.cpu ? `${d.cpu.coreCount} 核心` : ''}
        />
        <MetricCard
          icon={Zap} label="GPU 使用率" value={d?.gpu?.usage ?? '--'} unit="%"
          trend={0} color="#8b5cf6" glowColor="#8b5cf6"
          subtitle={d?.gpu?.vendor || ''}
        />
        <MetricCard
          icon={HardDrive} label="运行内存" value={d?.memory?.systemUsage ?? '--'} unit="%"
          trend={0} color="#ff8844" glowColor="#ff8844"
          subtitle={d?.memory ? `共 ${d.memory.systemTotal}MB | 进程 ${d.memory.pss}MB` : ''}
        />
        <MetricCard
          icon={Thermometer} label="温度" value={d?.temperature?.cpu ?? '--'} unit="°C"
          trend={0} color="#ff4466" glowColor="#ff4466"
          subtitle={d?.temperature ? `电池 ${d.temperature.battery}°C` : ''}
        />
        <MetricCard
          icon={Battery} label="电量" value={d?.battery?.level ?? '--'} unit="%"
          trend={0} color="#ffcc00" glowColor="#ffcc00"
          subtitle={d?.battery?.status || ''}
        />
        <MetricCard
          icon={Wifi} label="网络延迟" value={d?.network?.latency ?? '--'} unit="ms"
          trend={0} color="#00f0ff" glowColor="#00f0ff"
          subtitle={d?.network?.networkType || ''}
        />
      </div>

      {/* 实时图表 */}
      {history.length > 0 && (
        <div className="dashboard-charts">
          <div className="chart-row">
            <div className="chart-panel glass-panel">
              <div className="chart-header">
                <span className="chart-title">FPS 帧率趋势</span>
                <span className="chart-badge" style={{ color: fpsColor }}>{fps} fps</span>
              </div>
              <MiniChart data={history} dataKey="fps" color="#00ff88" height={120} />
            </div>
            <div className="chart-panel glass-panel">
              <div className="chart-header">
                <span className="chart-title">CPU 使用率</span>
                <span className="chart-badge" style={{ color: '#3b82f6' }}>
                  全局 {d?.cpu?.system ?? '--'}% | 应用 {d?.cpu?.app ?? '--'}%
                </span>
              </div>
              <ResponsiveContainer width="100%" height={120}>
                <AreaChart data={history}>
                  <defs>
                    <linearGradient id="grad-sysCpu-chart" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#3b82f6" stopOpacity={0.4} />
                      <stop offset="100%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="grad-appCpu-chart" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#60a5fa" stopOpacity={0.4} />
                      <stop offset="100%" stopColor="#60a5fa" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey="sysCpu" stroke="#3b82f6" strokeWidth={2} fill="url(#grad-sysCpu-chart)" dot={false} isAnimationActive={false} />
                  <Area type="monotone" dataKey="appCpu" stroke="#60a5fa" strokeWidth={2} fill="url(#grad-appCpu-chart)" dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="chart-row">
            <div className="chart-panel glass-panel">
              <div className="chart-header">
                <span className="chart-title">运行内存</span>
                <span className="chart-badge" style={{ color: '#ff8844' }}>{d?.memory?.systemUsage ?? '--'}%</span>
              </div>
              <MiniChart data={history} dataKey="memory" color="#ff8844" height={120} />
            </div>
            <div className="chart-panel glass-panel">
              <div className="chart-header">
                <span className="chart-title">卡顿率</span>
                <span className="chart-badge" style={{ color: '#ff4466' }}>{d?.fps?.jankRate ?? '--'}%</span>
              </div>
              <MiniChart data={history} dataKey="jankRate" color="#ff4466" height={120} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}