import { useState, useEffect, useRef } from 'react';
import { Cpu, Gauge, HardDrive, Thermometer, Battery, Wifi, Activity, TrendingUp, TrendingDown, Minus, Zap, AlertTriangle, Monitor } from 'lucide-react';
import { AreaChart, Area, ResponsiveContainer } from 'recharts';
import { useGameScope } from '../context/GameScopeContext';
import { useCollection } from '../hooks/useCollection';
import { useMetricHistory } from '../hooks/useMetricHistory';
import { formatBatteryStatus } from '../utils/metrics';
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

export default function Dashboard() {
  const { currentData, deviceInfo, packageName, setPackageName, lastDataTime, platform } = useGameScope();
  const { isCollecting, sessionId, error, start, stop } = useCollection();
  const history = useMetricHistory(currentData, 60);
  const initialLoadRef = useRef(true);
  const autoStartTimerRef = useRef(null);
  const collectedPackageRef = useRef('');
  const [dataStatus, setDataStatus] = useState('idle');

  useEffect(() => {
    if (initialLoadRef.current) {
      initialLoadRef.current = false;
      return;
    }
    clearTimeout(autoStartTimerRef.current);
    const normalizedPackage = packageName.trim();

    if (!normalizedPackage && isCollecting) {
      stop().catch(() => {});
      collectedPackageRef.current = '';
      return;
    }
    if (!normalizedPackage) return;
    if (isCollecting && normalizedPackage !== collectedPackageRef.current) {
      stop().catch(() => {});
      collectedPackageRef.current = '';
      return;
    }
    if (!isCollecting) {
      autoStartTimerRef.current = setTimeout(() => {
        collectedPackageRef.current = normalizedPackage;
        start({ intervalMs: 1000, durationMs: 0, record: false }).catch(() => {});
      }, 600);
    }
    return () => clearTimeout(autoStartTimerRef.current);
  }, [isCollecting, packageName, start, stop]);

  useEffect(() => {
    if (!isCollecting) {
      setDataStatus('idle');
      return;
    }
    const timer = setInterval(() => {
      if (!lastDataTime) setDataStatus('waiting');
      else if (Date.now() - lastDataTime > 5000) setDataStatus('stale');
      else setDataStatus('flowing');
    }, 1000);
    return () => clearInterval(timer);
  }, [isCollecting, lastDataTime]);

  const isActive = isCollecting;

  const d = currentData;
  const fps = d?.fps?.fps || 0;
  const fpsColor = fps >= 55 ? '#00ff88' : fps >= 30 ? '#ffcc00' : '#ff4466';

  // 网络延迟：-1 表示不可达，显示为 --
  const networkLatency = d?.network?.latency;
  const networkDisplay = networkLatency != null && networkLatency >= 0 ? networkLatency : '--';
  const networkType = d?.network?.networkType;

  const batteryStatus = formatBatteryStatus(d?.battery?.status);

  return (
    <div className="dashboard">
      {/* 控制面板 */}
      <div className="dashboard-control glass-panel">
        <div className="control-row">
          <div className="control-group">
            <label className="control-label">游戏包名</label>
            <input
              className="cyber-input"
              value={packageName}
              onChange={event => setPackageName(event.target.value)}
              placeholder="请输入游戏包名"
            />
          </div>

          <div className="control-group control-actions">
            {isCollecting ? (
              <>
                <span className="monitor-status-active">
                  <span className="monitor-pulse-inline" /> 实时显示中
                </span>
                {dataStatus !== 'idle' && (
                  <span className={`data-status ${dataStatus}`}>
                    <span className="data-status-dot" />
                    {dataStatus === 'flowing' ? '数据收集中' :
                     dataStatus === 'stale' ? '数据中断' : '等待数据...'}
                  </span>
                )}
              </>
            ) : (
              <span className="monitor-hint">输入包名后自动显示数据</span>
            )}
          </div>
        </div>

        {deviceInfo && (
          <div className="device-info-bar">
            <div className="device-info-item">
              <Monitor size={14} />
              <span>{deviceInfo.brand ? `${deviceInfo.brand} ` : ''}{deviceInfo.model || deviceInfo.name}</span>
            </div>
            <div className="device-info-item">
              <span>{platform === 'ios' ? `iOS ${deviceInfo.iosVersion || ''}` : `Android ${deviceInfo.androidVersion || ''}`}</span>
            </div>
            {isActive && (
              <div className="device-info-item">
                <div className="monitor-pulse" />
                <span>实时显示中 | {history.length} 个数据点</span>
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
              <p>输入游戏包名即可自动开始采集，或前往"实时采集"页面进行完整数据采集</p>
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
          icon={Monitor} label="全局 CPU Global CPU" value={d?.cpu?.system ?? '--'} unit="%"
          trend={history.length >= 2 ? (history[history.length-1]?.sysCpu || 0) - (history[history.length-2]?.sysCpu || 0) : 0}
          color="#3b82f6" glowColor="#3b82f6"
        />
        <MetricCard
          icon={Cpu} label="应用 CPU App CPU" value={d?.cpu?.app ?? '--'} unit="%"
          trend={history.length >= 2 ? (history[history.length-1]?.appCpu || 0) - (history[history.length-2]?.appCpu || 0) : 0}
          color="#60a5fa" glowColor="#60a5fa"
          subtitle={d?.cpu ? `${d.cpu.coreCount} 核心` : ''}
        />
        <MetricCard
          icon={Zap} label="GPU 使用率 GPU Usage" value={d?.gpu?.usage ?? '--'} unit="%"
          trend={0} color="#8b5cf6" glowColor="#8b5cf6"
          subtitle={d?.gpu?.vendor || ''}
        />
        <MetricCard
          icon={HardDrive} label="运行内存 Memory" value={d?.memory?.systemUsage ?? '--'} unit="%"
          trend={0} color="#ff8844" glowColor="#ff8844"
          subtitle={d?.memory ? `共 ${d.memory.systemTotal}MB | 进程 ${d.memory.pss}MB` : ''}
        />
        <MetricCard
          icon={Thermometer} label="温度 Temperature" value={platform === 'ios' ? 'N/A' : (d?.temperature?.battery ?? '--')} unit="°C"
          trend={0} color="#ff4466" glowColor="#ff4466"
          subtitle={platform === 'ios' ? '不支持' : (d?.temperature ? `电池 ${d.temperature.battery}°C` : '')}
        />
        <MetricCard
          icon={Battery} label="电量 Battery" value={platform === 'ios' ? 'N/A' : (d?.battery?.level ?? '--')} unit="%"
          trend={0} color="#ffcc00" glowColor="#ffcc00"
          subtitle={platform === 'ios' ? '不支持' : batteryStatus}
        />
        <MetricCard
          icon={Wifi} label="网络延迟 Network" value={networkDisplay} unit="ms"
          trend={0} color="#00f0ff" glowColor="#00f0ff"
          subtitle={networkType || ''}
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