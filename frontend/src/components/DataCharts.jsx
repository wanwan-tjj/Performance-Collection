import { useState, useEffect } from 'react';
import { BarChart3, TrendingUp, AlertCircle } from 'lucide-react';
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, Area, ComposedChart } from 'recharts';
import './DataCharts.css';

export default function DataCharts() {
  const [sessions, setSessions] = useState([]);
  const [selectedSession, setSelectedSession] = useState('');
  const [sessionData, setSessionData] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { loadSessions(); }, []);

  useEffect(() => {
    if (selectedSession) loadSessionData(selectedSession);
  }, [selectedSession]);

  const loadSessions = async () => {
    try {
      const res = await fetch('/api/sessions');
      if (!res.ok) throw new Error('加载失败');
      const data = await res.json();
      setSessions(data);
      if (data.length > 0 && !selectedSession) {
        setSelectedSession(data[data.length - 1].id);
      }
    } catch {}
  };

  const loadSessionData = async (id) => {
    setLoading(true);
    try {
      const [dataRes, summaryRes] = await Promise.all([
        fetch(`/api/sessions/${id}/data`),
        fetch(`/api/sessions/${id}/summary`),
      ]);
      if (!dataRes.ok || !summaryRes.ok) throw new Error('加载失败');
      const data = await dataRes.json();
      const sum = await summaryRes.json();
      setSessionData(Array.isArray(data) ? data.map((d, i) => ({ ...d, index: i })) : []);
      setSummary(sum);
    } catch {}
    setLoading(false);
  };

  const formatSessionLabel = (s) => {
    const d = new Date(s.startTime);
    return `${s.packageName} - ${d.toLocaleString('zh-CN')} (${s.dataPoints}点)`;
  };

  const chartData = sessionData.map((d, i) => ({
    index: i,
    fps: d.fps?.fps || 0,
    systemCpu: d.cpu?.system || 0,
    appCpu: d.cpu?.app || 0,
    gpu: d.gpu?.usage || 0,
    memory: d.memory?.pss || 0,
    temperature: d.temperature?.cpu || 0,
    battery: d.battery?.level || 0,
    network: d.network?.latency || 0,
    jankRate: d.fps?.jankRate || 0,
  }));

  return (
    <div className="data-charts">
      {/* 会话选择 */}
      <div className="chart-controls glass-panel">
        <div className="chart-controls-inner">
          <BarChart3 size={20} color="#00f0ff" />
          <select
            className="cyber-input"
            value={selectedSession}
            onChange={e => setSelectedSession(e.target.value)}
            style={{ flex: 1 }}
          >
            {sessions.length === 0 && <option value="">暂无历史会话</option>}
            {sessions.map(s => (
              <option key={s.id} value={s.id}>{formatSessionLabel(s)}</option>
            ))}
          </select>
          <button className="cyber-button" onClick={loadSessions}>刷新</button>
        </div>
      </div>

      {sessions.length === 0 && (
        <div className="empty-state glass-panel">
          <AlertCircle size={32} color="#8888aa" />
          <p>暂无历史采集数据</p>
          <span>前往"实时采集"页面开始采集数据</span>
        </div>
      )}

      {loading && <div className="loading">加载中...</div>}

      {summary && chartData.length > 0 && (
        <>
          {/* 摘要卡片 */}
          <div className="summary-row">
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#00ff88' }}>{summary.fps.avg}</div>
              <div className="summary-label">平均 FPS</div>
              <div className="summary-range">{summary.fps.min} ~ {summary.fps.max}</div>
            </div>
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#3b82f6' }}>{summary.systemCpu.avg}%</div>
              <div className="summary-label">平均全局CPU</div>
              <div className="summary-range">{summary.systemCpu.min} ~ {summary.systemCpu.max}%</div>
            </div>
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#60a5fa' }}>{summary.appCpu.avg}%</div>
              <div className="summary-label">平均应用CPU</div>
              <div className="summary-range">{summary.appCpu.min} ~ {summary.appCpu.max}%</div>
            </div>
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#ff8844' }}>{summary.memory.avg} MB</div>
              <div className="summary-label">平均内存</div>
              <div className="summary-range">峰值 {summary.memory.max} MB</div>
            </div>
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#ff4466' }}>{summary.temperature.avg}°C</div>
              <div className="summary-label">平均温度</div>
              <div className="summary-range">峰值 {summary.temperature.max}°C</div>
            </div>
            <div className="summary-card glass-panel">
              <div className="summary-value" style={{ color: '#8b5cf6' }}>{summary.jank.avgRate}%</div>
              <div className="summary-label">卡顿率</div>
              <div className="summary-range">最大 {summary.jank.maxRate}%</div>
            </div>
          </div>

          {/* FPS + CPU 组合图 */}
          <div className="chart-section glass-panel">
            <div className="chart-section-header">FPS & CPU 趋势</div>
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="index" stroke="#444466" fontSize={11} label={{ value: '采样点', position: 'bottom', fill: '#666' }} />
                <YAxis yAxisId="left" stroke="#00ff88" fontSize={11} />
                <YAxis yAxisId="right" orientation="right" stroke="#3b82f6" fontSize={11} />
                <Tooltip contentStyle={{ background: '#0d0d1f', border: '1px solid #1e1e3f', borderRadius: 6, color: '#e8e8f0', fontSize: 12 }} />
                <Legend />
                <Area yAxisId="left" type="monotone" dataKey="fps" name="FPS" stroke="#00ff88" fill="#00ff88" fillOpacity={0.1} dot={false} />
                <Line yAxisId="right" type="monotone" dataKey="systemCpu" name="全局CPU %" stroke="#3b82f6" strokeWidth={2} dot={false} />
                <Line yAxisId="right" type="monotone" dataKey="appCpu" name="应用CPU %" stroke="#60a5fa" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* 内存 + 温度 */}
          <div className="chart-section glass-panel">
            <div className="chart-section-header">内存 & 温度趋势</div>
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="index" stroke="#444466" fontSize={11} />
                <YAxis yAxisId="left" stroke="#ff8844" fontSize={11} />
                <YAxis yAxisId="right" orientation="right" stroke="#ff4466" fontSize={11} />
                <Tooltip contentStyle={{ background: '#0d0d1f', border: '1px solid #1e1e3f', borderRadius: 6, color: '#e8e8f0', fontSize: 12 }} />
                <Legend />
                <Area yAxisId="left" type="monotone" dataKey="memory" name="内存 MB" stroke="#ff8844" fill="#ff8844" fillOpacity={0.1} dot={false} />
                <Line yAxisId="right" type="monotone" dataKey="temperature" name="温度 °C" stroke="#ff4466" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* 卡顿率 + 网络 */}
          <div className="chart-section glass-panel">
            <div className="chart-section-header">卡顿率 & 网络延迟</div>
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="index" stroke="#444466" fontSize={11} />
                <YAxis yAxisId="left" stroke="#ff4466" fontSize={11} />
                <YAxis yAxisId="right" orientation="right" stroke="#00f0ff" fontSize={11} />
                <Tooltip contentStyle={{ background: '#0d0d1f', border: '1px solid #1e1e3f', borderRadius: 6, color: '#e8e8f0', fontSize: 12 }} />
                <Legend />
                <Bar yAxisId="left" dataKey="jankRate" name="卡顿率 %" fill="#ff4466" fillOpacity={0.6} />
                <Line yAxisId="right" type="monotone" dataKey="network" name="网络延迟 ms" stroke="#00f0ff" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  );
}