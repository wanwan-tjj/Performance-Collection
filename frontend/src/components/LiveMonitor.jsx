import { useState, useEffect, useRef } from 'react';
import { Play, Square, Cpu, Gauge, Zap, HardDrive, Thermometer, Battery, Wifi, Activity, AlertTriangle, Clock, Monitor, Smartphone, Timer } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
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

function RealtimeChart({ data, dataKey, color, label, unit, height = 160, threshold, thresholdLabel }) {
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

export default function LiveMonitor({ currentData, isCollecting, sessionId, setSessionId, setIsCollecting, setDeviceInfo, socket, packageName, setPackageName, lastDataTime }) {
  const [intervalMs, setIntervalMs] = useState(1000);
  const [history, setHistory] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [devices, setDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState('');
  const [deviceInfoLocal, setDeviceInfoLocal] = useState(null);
  const [durationPreset, setDurationPreset] = useState(0);       // 预设时长索引
  const [customDuration, setCustomDuration] = useState('');       // 自定义时长(秒)
  const [remaining, setRemaining] = useState(0);                  // 倒计时
  const [dataStatus, setDataStatus] = useState('idle');           // 'idle' | 'waiting' | 'flowing' | 'stale'
  const timerRef = useRef(null);
  const countdownRef = useRef(null);
  const MAX_POINTS = 120;

  // 计算实际时长(秒)
  const getDurationSeconds = () => {
    if (durationPreset === -1) {
      return parseInt(customDuration) || 0;
    }
    return DURATION_PRESETS.find(p => p.value === durationPreset)?.value || 0;
  };

  useEffect(() => {
    loadDevices();
    syncCollectionStatus();
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, []);

  const syncCollectionStatus = async () => {
    try {
      const res = await fetch('/api/collect/status');
      if (!res.ok) return;
      const data = await res.json();
      // 只在采集会话（非监控模式）时才恢复状态
      if (data.isCollecting && data.sessionId && data.sessionId !== 'monitor') {
        setIsCollecting(true);
        setSessionId(data.sessionId);
        if (data.packageName) {
          setPackageName(data.packageName);
        }
        setIntervalMs(data.intervalMs || 1000);
      }
    } catch {}
  };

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
          frameTime: currentData.fps?.avgFrameTime || 0,
        }];
        return next.length > MAX_POINTS ? next.slice(-MAX_POINTS) : next;
      });
    }
  }, [currentData]);

  // 自动停止采集：当用户清空包名时自动停止
  useEffect(() => {
    if (!packageName.trim() && isCollecting) {
      stopCollection();
    }
  }, [packageName, isCollecting]);

  // 数据流入状态检测（每秒检查一次）
  useEffect(() => {
    if (!isCollecting) {
      setDataStatus('idle');
      return;
    }
    const timer = setInterval(() => {
      if (!lastDataTime) {
        setDataStatus('waiting');
      } else if (Date.now() - lastDataTime > 3000) {
        setDataStatus('stale');
      } else {
        setDataStatus('flowing');
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isCollecting, lastDataTime]);

  useEffect(() => {
    if (isCollecting) {
      timerRef.current = setInterval(() => setElapsed(e => e + 1), 1000);

      const dur = getDurationSeconds();
      if (dur > 0) {
        setRemaining(dur);
        countdownRef.current = setInterval(() => {
          setRemaining(r => {
            if (r <= 1) {
              clearInterval(countdownRef.current);
              // 倒计时归零，等待后端停止通知更新状态
              return 0;
            }
            return r - 1;
          });
        }, 1000);
      } else {
        setRemaining(0);
      }
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      if (countdownRef.current) clearInterval(countdownRef.current);
      setElapsed(0);
      setRemaining(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, [isCollecting]);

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

  const startCollection = async () => {
    if (!packageName.trim()) {
      setError('请输入游戏包名');
      return;
    }
    setError('');
    setHistory([]);

    const dur = getDurationSeconds();
    const durationMs = dur > 0 ? dur * 1000 : 0;

    try {
      const res = await fetch('/api/collect/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageName: packageName.trim(),
          deviceId: selectedDevice || undefined,
          intervalMs,
          durationMs,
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
      setSessionId(data.sessionId);
      setDeviceInfo(data.deviceInfo);
      setDeviceInfoLocal(data.deviceInfo);
      setIsCollecting(true);
    } catch (err) {
      setError(err.message || '启动采集失败，请检查后端服务');
    }
  };

  const stopCollection = async () => {
    try {
      await fetch('/api/collect/stop', { method: 'POST' });
    } catch {}
    setIsCollecting(false);
  };

  const d = currentData;
  const fps = d?.fps?.fps || 0;
  const fpsColor = fps >= 55 ? '#00ff88' : fps >= 30 ? '#ffcc00' : '#ff4466';
  const showDeviceSelect = devices.length > 1;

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
              placeholder="例如: com.tencent.tmgp.sgame"
            />
          </div>
          <div className="control-group">
            <label className="control-label">采集间隔</label>
            <select
              className="cyber-input"
              value={intervalMs}
              onChange={e => setIntervalMs(Number(e.target.value))}
              disabled={isCollecting}
            >
              <option value={500}>500ms - 高频</option>
              <option value={1000}>1000ms - 标准</option>
              <option value={2000}>2000ms - 低频</option>
              <option value={5000}>5000ms - 省电</option>
            </select>
          </div>

          {/* 设备选择 - 多设备时显示 */}
          {showDeviceSelect && (
            <div className="control-group">
              <label className="control-label">
                <Smartphone size={12} /> 目标设备
              </label>
              <select
                className="cyber-input"
                value={selectedDevice}
                onChange={e => setSelectedDevice(e.target.value)}
                disabled={isCollecting}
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

          {/* 时长选择 */}
          <div className="control-group">
            <label className="control-label">
              <Timer size={12} /> 采集时长
            </label>
            <select
              className="cyber-input"
              value={durationPreset}
              onChange={e => setDurationPreset(Number(e.target.value))}
              disabled={isCollecting}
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
                disabled={isCollecting}
                style={{ width: 100 }}
              />
            </div>
          )}

          <div className="control-group control-actions">
            {!isCollecting ? (
              <button className="cyber-button success" onClick={startCollection}>
                <Play size={16} /> 开始采集
              </button>
            ) : (
              <>
                <button className="cyber-button danger" onClick={stopCollection}>
                  <Square size={16} /> 停止采集
                </button>
                {dataStatus !== 'idle' && (
                  <span className={`data-status ${dataStatus}`}>
                    <span className="data-status-dot" />
                    {dataStatus === 'flowing' ? '数据收集中' :
                     dataStatus === 'stale' ? '数据中断' : '等待数据...'}
                  </span>
                )}
              </>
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
          <HUDDigit value={fps} label="FPS" unit="帧/秒" color={fpsColor} size="large" />
          <div className="hud-sub-items">
            <HUDDigit value={d?.cpu?.system} label="全局CPU" unit="%" color="#3b82f6" />
            <HUDDigit value={d?.cpu?.app} label="应用CPU" unit="%" color="#60a5fa" />
            <HUDDigit value={d?.gpu?.usage} label="GPU" unit="%" color="#8b5cf6" />
            <HUDDigit value={d?.memory?.systemUsage} label="MEM" unit="%" color="#ff8844" />
          </div>
        </div>
        <div className="hud-secondary glass-panel">
          <HUDDigit value={d?.temperature?.cpu} label="温度" unit="°C" color="#ff4466" />
          <HUDDigit value={d?.battery?.level} label="电量" unit="%" color="#ffcc00" />
          <HUDDigit value={d?.network?.latency} label="延迟" unit="ms" color="#00f0ff" />
          <HUDDigit value={d?.fps?.jankRate} label="卡顿率" unit="%" color={d?.fps?.jankRate > 10 ? '#ff4466' : '#00ff88'} />
        </div>
      </div>

      {/* 实时图表 */}
      <div className="live-charts">
        <RealtimeChart data={history} dataKey="fps" color="#00ff88" label="FPS 帧率" unit="fps" threshold={30} thresholdLabel="30fps" />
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