import { useState, useEffect, useRef } from 'react';
import { Play, Square, AlertTriangle, Clock, Monitor, Timer } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import { useGameScope } from '../context/GameScopeContext';
import { useCollection } from '../hooks/useCollection';
import { useMetricHistory } from '../hooks/useMetricHistory';
import './LiveMonitor.css';

function HUDDigit({ value, label, unit, color = '#00f0ff', size = 'large' }) {
  const displayValue = value !== null && value !== undefined ? value : '--';
  return (
    <div className="hud-digit">
      <div className="hud-digit-value" style={{ color, fontSize: size === 'large' ? '48px' : '28px' }}>
        {displayValue}
      </div>
      <div className="hud-digit-unit">{unit}</div>
      <div className="hud-digit-label">{label}</div>
    </div>
  );
}

function RealtimeChart({ data, dataKey, color, label, unit, height = 160, threshold }) {
  if (!data || data.length === 0) {
    return (
      <div className="realtime-chart glass-panel">
        <div className="realtime-chart-header">{label}</div>
        <div className="realtime-chart-empty">等待数据...</div>
      </div>
    );
  }

  return (
    <div className="realtime-chart glass-panel">
      <div className="realtime-chart-header">
        <span>{label}</span>
        <span style={{ color, fontFamily: 'var(--font-mono)', fontSize: 14 }}>
          {data[data.length-1]?.[dataKey] ?? '--'} {unit}
        </span>
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data}>
          <defs>
            <linearGradient id={`grad-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.3} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
          <XAxis dataKey="time" stroke="#444466" fontSize={10} tickFormatter={v => `${v}s`} />
          <YAxis stroke="#444466" fontSize={10} />
          <Tooltip
            contentStyle={{
              background: '#0d0d1f',
              border: '1px solid #1e1e3f',
              borderRadius: 6,
              color: '#e8e8f0',
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
            }}
          />
          {threshold && <ReferenceLine y={threshold} stroke="#ff4466" strokeDasharray="4 4" />}
          <Area type="monotone" dataKey={dataKey} stroke={color} strokeWidth={2} fill={`url(#grad-${dataKey})`} dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const DURATION_PRESETS = [
  { label: '无限', value: 0 },
  { label: '30秒', value: 30 },
  { label: '1分钟', value: 60 },
  { label: '3分钟', value: 180 },
  { label: '5分钟', value: 300 },
  { label: '10分钟', value: 600 },
  { label: '30分钟', value: 1800 },
  { label: '自定义', value: -1 },
];

function formatTime(s) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

export default function LiveMonitor() {
  const { currentData, deviceInfo, packageName, setPackageName, lastDataTime, platform } = useGameScope();
  const {
    isCollecting,
    record: isRecording,
    intervalMs: restoredInterval,
    elapsed,
    remaining,
    error,
    start,
    stop,
  } = useCollection();
  const [intervalMs, setIntervalMs] = useState(restoredInterval || 1000);
  const [durationPreset, setDurationPreset] = useState(0);
  const [customDuration, setCustomDuration] = useState('');
  const [dataStatus, setDataStatus] = useState('idle');
  const initialLoadRef = useRef(true);
  const autoStartTimerRef = useRef(null);
  const manualStartRef = useRef(false);
  const history = useMetricHistory(currentData, 120);

  useEffect(() => {
    if (restoredInterval) setIntervalMs(restoredInterval);
  }, [restoredInterval]);

  const getDurationSeconds = () => {
    if (durationPreset === -1) return parseInt(customDuration) || 0;
    return DURATION_PRESETS.find(preset => preset.value === durationPreset)?.value || 0;
  };

  useEffect(() => {
    if (initialLoadRef.current) {
      initialLoadRef.current = false;
      return;
    }
    clearTimeout(autoStartTimerRef.current);
    const normalizedPackage = packageName.trim();
    if (!normalizedPackage && isCollecting) {
      stop().catch(() => {});
      return;
    }
    if (!normalizedPackage) return;
    if (!manualStartRef.current && !isCollecting) {
      autoStartTimerRef.current = setTimeout(() => {
        start({ intervalMs, durationMs: 0, record: false }).catch(() => {});
      }, 600);
    }
    return () => clearTimeout(autoStartTimerRef.current);
  }, [intervalMs, isCollecting, packageName, start, stop]);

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

  const startRecording = async () => {
    if (manualStartRef.current) return;
    manualStartRef.current = true;
    clearTimeout(autoStartTimerRef.current);
    try {
      const durationSeconds = getDurationSeconds();
      await start({
        intervalMs,
        durationMs: durationSeconds > 0 ? durationSeconds * 1000 : 0,
        record: true,
      });
    } catch {
      // 失败原因已由 useCollection 写入 error，这里仅避免中断
    } finally {
      manualStartRef.current = false;
    }
  };

  const stopRecording = async () => {
    if (manualStartRef.current) return;
    manualStartRef.current = true;
    clearTimeout(autoStartTimerRef.current);
    try {
      await start({ intervalMs, durationMs: 0, record: false });
    } catch {
      // 失败原因已由 useCollection 写入 error，这里仅避免中断
    } finally {
      manualStartRef.current = false;
    }
  };
  const d = currentData;
  const fps = d?.fps?.fps || 0;
  const fpsColor = fps >= 55 ? '#00ff88' : fps >= 30 ? '#ffcc00' : '#ff4466';
  const netLatency = d?.network?.latency;
  const networkDisplay = netLatency != null && netLatency >= 0 ? netLatency : '--';

  return (
    <div className="live-monitor">
      {/* 控制面板 */}
      <div className="control-panel glass-panel">
        <div className="control-row">
          <div className="control-group">
            <label className="control-label">游戏包名</label>
            <input
              className="cyber-input"
              value={packageName}
              onChange={e => {
                setPackageName(e.target.value);
              }}
              placeholder={platform === 'ios' ? 'e.g. com.example.app' : 'e.g. com.tencent.tmgp.sgame'}
            />
          </div>
          <div className="control-group">
            <label className="control-label">采集间隔</label>
            <select
              className="cyber-input"
              value={intervalMs}
              onChange={e => setIntervalMs(Number(e.target.value))}
            >
              <option value={500}>500ms - 高频</option>
              <option value={1000}>1000ms - 标准</option>
              <option value={2000}>2000ms - 低频</option>
              <option value={5000}>5000ms - 省电</option>
            </select>
          </div>

          <div className="control-group">
            <label className="control-label">
              <Timer size={12} /> 采集时长
            </label>
            <select
              className="cyber-input"
              value={durationPreset}
              onChange={e => setDurationPreset(Number(e.target.value))}
            >
              {DURATION_PRESETS.map(p => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </div>

          {durationPreset === -1 && (
            <div className="control-group">
              <label className="control-label">自定义(秒)</label>
              <input
                className="cyber-input"
                type="number"
                min={1}
                value={customDuration}
                onChange={e => setCustomDuration(e.target.value)}
                placeholder="秒数"
                style={{ width: 100 }}
              />
            </div>
          )}

          <div className="control-group control-actions">
            {!isRecording ? (
              <button className="cyber-button success" onClick={startRecording}>
                <Play size={16} /> 开始记录
              </button>
            ) : (
              <button className="cyber-button danger" onClick={stopRecording}>
                <Square size={16} /> 停止记录
              </button>
            )}
            {isCollecting && dataStatus !== 'idle' && (
              <span className={`data-status ${dataStatus}`}>
                <span className="data-status-dot" />
                {dataStatus === 'flowing'
                  ? (isRecording ? '录制中' : '数据收集中')
                  : dataStatus === 'stale' ? '数据中断' : '等待数据...'}
              </span>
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
            {isCollecting && (
              <>
                <div className="device-info-item">
                  <Clock size={14} />
                  <span>已运行 {formatTime(elapsed)}</span>
                </div>
                {remaining > 0 && (
                  <div className="device-info-item countdown">
                    <Timer size={14} />
                    <span className={remaining <= 10 ? 'countdown-warn' : ''}>
                      剩余 {formatTime(remaining)}
                    </span>
                  </div>
                )}
              </>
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

      {/* HUD 核心指标 */}
      <div className="hud-grid">
        <div className="hud-main glass-panel">
          <HUDDigit value={fps} label="FPS 帧率" unit="帧/秒" color={fpsColor} size="large" />
          <div className="hud-sub-items">
            <HUDDigit value={d?.cpu?.system} label="Global CPU" unit="%" color="#3b82f6" />
            <HUDDigit value={d?.cpu?.app} label="App CPU" unit="%" color="#60a5fa" />
            <HUDDigit value={d?.gpu?.usage} label="GPU" unit="%" color="#8b5cf6" />
            <HUDDigit value={d?.memory?.systemUsage} label="Memory" unit="%" color="#ff8844" />
          </div>
        </div>
        <div className="hud-secondary glass-panel">
          <HUDDigit value={platform === 'ios' ? 'N/A' : (d?.temperature?.battery ?? '--')} label="温度 Temperature" unit="°C" color="#ff4466" />
          <HUDDigit value={platform === 'ios' ? 'N/A' : (d?.battery?.level ?? '--')} label="电量 Battery" unit="%" color="#ffcc00" />
          <HUDDigit value={networkDisplay} label="网络延迟 Network" unit={platform === 'ios' ? '' : 'ms'} color="#00f0ff" />
          <HUDDigit value={d?.fps?.jankRate ?? '--'} label="卡顿率 Jank Rate" unit="%" color={d?.fps?.jankRate > 10 ? '#ff4466' : '#00ff88'} />
        </div>
      </div>

      {/* 实时图表 */}
      <div className="live-charts">
        <RealtimeChart data={history} dataKey="fps" color="#00ff88" label="FPS 帧率" unit="fps" threshold={30} />
        {history.length > 0 ? (
          <div className="realtime-chart glass-panel">
            <div className="realtime-chart-header">
              <span>CPU 使用率</span>
              <span style={{ color: '#3b82f6', fontFamily: 'var(--font-mono)', fontSize: 14 }}>
                全局 {d?.cpu?.system ?? '--'}% | 应用 {d?.cpu?.app ?? '--'}%
              </span>
            </div>
            <ResponsiveContainer width="100%" height={160}>
              <AreaChart data={history}>
                <defs>
                  <linearGradient id="grad-live-sysCpu" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3b82f6" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="#3b82f6" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="grad-live-appCpu" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#60a5fa" stopOpacity={0.3} />
                    <stop offset="100%" stopColor="#60a5fa" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="time" stroke="#444466" fontSize={10} tickFormatter={v => `${v}s`} />
                <YAxis stroke="#444466" fontSize={10} />
                <Tooltip
                  contentStyle={{
                    background: '#0d0d1f',
                    border: '1px solid #1e1e3f',
                    borderRadius: 6,
                    color: '#e8e8f0',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                  }}
                />
                <ReferenceLine y={80} stroke="#ff4466" strokeDasharray="4 4" />
                <Area type="monotone" dataKey="sysCpu" stroke="#3b82f6" strokeWidth={2} fill="url(#grad-live-sysCpu)" dot={false} isAnimationActive={false} />
                <Area type="monotone" dataKey="appCpu" stroke="#60a5fa" strokeWidth={2} fill="url(#grad-live-appCpu)" dot={false} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="realtime-chart glass-panel">
            <div className="realtime-chart-header">CPU 使用率</div>
            <div className="realtime-chart-empty">等待数据...</div>
          </div>
        )}
        <RealtimeChart data={history} dataKey="memory" color="#ff8844" label="运行内存" unit="%" />
        <RealtimeChart data={history} dataKey="temperature" color="#ff4466" label="温度" unit="°C" threshold={45} />
        <RealtimeChart data={history} dataKey="frameTime" color="#8b5cf6" label="帧时间" unit="ms" threshold={16.67} />
        <RealtimeChart data={history} dataKey="network" color="#00f0ff" label="网络延迟" unit="ms" threshold={100} />
      </div>
    </div>
  );
}