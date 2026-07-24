import { useState, useEffect } from 'react';
import { FileText, Download, FileSpreadsheet, FileDown, AlertCircle, CheckCircle, Clock, Activity, Cpu, HardDrive, Thermometer, Wifi, Zap } from 'lucide-react';
import './ReportGenerator.css';

export default function ReportGenerator() {
  const [sessions, setSessions] = useState([]);
  const [selectedSession, setSelectedSession] = useState('');
  const [summary, setSummary] = useState(null);
  const [exporting, setExporting] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => { loadSessions(); }, []);

  useEffect(() => {
    if (selectedSession) loadSummary(selectedSession);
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

  const loadSummary = async (id) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/sessions/${id}/summary`);
      if (!res.ok) throw new Error('加载失败');
      const data = await res.json();
      setSummary(data);
    } catch {}
    setLoading(false);
  };

  const exportFile = async (format) => {
    if (!selectedSession) return;
    setExporting(format);
    try {
      const res = await fetch(`/api/sessions/${selectedSession}/export/${format}`);
      if (!res.ok) throw new Error('导出失败');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `performance-report-${selectedSession}.${format === 'excel' ? 'xlsx' : 'pdf'}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('导出失败，请检查数据是否存在');
    }
    setExporting('');
  };

  const formatSessionLabel = (s) => {
    const d = new Date(s.startTime);
    return `${s.packageName} - ${d.toLocaleString('zh-CN')} (${s.dataPoints}点)`;
  };

  const getGrade = (value, thresholds) => {
    if (value >= thresholds.excellent) return { label: '优秀', color: '#00ff88' };
    if (value >= thresholds.good) return { label: '良好', color: '#ffcc00' };
    return { label: '需优化', color: '#ff4466' };
  };

  return (
    <div className="report-generator">
      {/* 控制 */}
      <div className="report-controls glass-panel">
        <div className="report-controls-inner">
          <FileText size={20} color="#00f0ff" />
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

        {selectedSession && (
          <div className="export-actions">
            <button className="cyber-button" onClick={() => exportFile('excel')} disabled={exporting === 'excel'}>
              <FileSpreadsheet size={16} />
              {exporting === 'excel' ? '导出中...' : '导出 Excel'}
            </button>
            <button className="cyber-button" onClick={() => exportFile('pdf')} disabled={exporting === 'pdf'}>
              <FileDown size={16} />
              {exporting === 'pdf' ? '导出中...' : '导出 PDF'}
            </button>
          </div>
        )}
      </div>

      {sessions.length === 0 && (
        <div className="empty-state glass-panel">
          <AlertCircle size={32} color="#8888aa" />
          <p>暂无历史采集数据</p>
          <span>前往"实时采集"页面开始采集数据</span>
        </div>
      )}

      {loading && <div className="loading">加载中...</div>}

      {summary && (
        <div className="report-content">
          {/* 报告标题 */}
          <div className="report-header glass-panel">
            <h2>游戏性能测试报告</h2>
            <div className="report-meta">
              <div className="meta-item">
                <span className="meta-label">应用包名</span>
                <span className="meta-value">{summary.sessionInfo?.packageName || 'N/A'}</span>
              </div>
              <div className="meta-item">
                <span className="meta-label">设备型号</span>
                <span className="meta-value">{summary.sessionInfo?.deviceModel || 'N/A'}</span>
              </div>
              <div className="meta-item">
                <span className="meta-label">测试时长</span>
                <span className="meta-value">{summary.duration}s</span>
              </div>
              <div className="meta-item">
                <span className="meta-label">数据点数</span>
                <span className="meta-value">{summary.dataPoints}</span>
              </div>
            </div>
          </div>

          {/* 性能评分 */}
          <div className="score-grid">
            <div className="score-card glass-panel">
              <Activity size={20} />
              <div className="score-label">FPS</div>
              <div className="score-value" style={{ color: summary.fps.avg >= 55 ? '#00ff88' : summary.fps.avg >= 30 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(summary.fps.avg, { excellent: 55, good: 30 }).label}
              </div>
              <div className="score-detail">{summary.fps.avg} fps</div>
            </div>
            <div className="score-card glass-panel">
              <Cpu size={20} />
              <div className="score-label">全局CPU</div>
              <div className="score-value" style={{ color: summary.systemCpu.avg < 60 ? '#00ff88' : summary.systemCpu.avg < 80 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(60 - summary.systemCpu.avg, { excellent: 30, good: 10 }).label}
              </div>
              <div className="score-detail">{summary.systemCpu.avg}%</div>
            </div>
            <div className="score-card glass-panel">
              <Cpu size={20} />
              <div className="score-label">应用CPU</div>
              <div className="score-value" style={{ color: summary.appCpu.avg < 30 ? '#00ff88' : summary.appCpu.avg < 50 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(50 - summary.appCpu.avg, { excellent: 25, good: 10 }).label}
              </div>
              <div className="score-detail">{summary.appCpu.avg}%</div>
            </div>
            <div className="score-card glass-panel">
              <HardDrive size={20} />
              <div className="score-label">内存</div>
              <div className="score-value" style={{ color: summary.memory.avg < 1024 ? '#00ff88' : summary.memory.avg < 2048 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(2048 - summary.memory.avg, { excellent: 1024, good: 512 }).label}
              </div>
              <div className="score-detail">{summary.memory.avg} MB</div>
            </div>
            <div className="score-card glass-panel">
              <Thermometer size={20} />
              <div className="score-label">温度</div>
              <div className="score-value" style={{ color: summary.temperature.avg < 40 ? '#00ff88' : summary.temperature.avg < 45 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(45 - summary.temperature.avg, { excellent: 10, good: 5 }).label}
              </div>
              <div className="score-detail">{summary.temperature.avg}°C</div>
            </div>
            <div className="score-card glass-panel">
              <Zap size={20} />
              <div className="score-label">卡顿率</div>
              <div className="score-value" style={{ color: summary.jank.avgRate < 5 ? '#00ff88' : summary.jank.avgRate < 10 ? '#ffcc00' : '#ff4466' }}>
                {getGrade(10 - summary.jank.avgRate, { excellent: 5, good: 2 }).label}
              </div>
              <div className="score-detail">{summary.jank.avgRate}%</div>
            </div>
          </div>

          {/* 详细数据 */}
          <div className="detail-table glass-panel">
            <h3>性能数据详情</h3>
            <table className="perf-table">
              <thead>
                <tr>
                  <th>指标</th>
                  <th>平均值</th>
                  <th>最小值</th>
                  <th>最大值</th>
                  <th>标准差</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>FPS</td>
                  <td style={{ color: '#00ff88' }}>{summary.fps.avg} fps</td>
                  <td>{summary.fps.min} fps</td>
                  <td>{summary.fps.max} fps</td>
                  <td>{summary.fps.stdDev}</td>
                </tr>
                <tr>
                  <td>全局CPU</td>
                  <td style={{ color: '#3b82f6' }}>{summary.systemCpu.avg}%</td>
                  <td>{summary.systemCpu.min}%</td>
                  <td>{summary.systemCpu.max}%</td>
                  <td>{summary.systemCpu.stdDev}</td>
                </tr>
                <tr>
                  <td>应用CPU</td>
                  <td style={{ color: '#60a5fa' }}>{summary.appCpu.avg}%</td>
                  <td>{summary.appCpu.min}%</td>
                  <td>{summary.appCpu.max}%</td>
                  <td>{summary.appCpu.stdDev}</td>
                </tr>
                <tr>
                  <td>GPU</td>
                  <td style={{ color: '#8b5cf6' }}>{summary.gpu.avg}%</td>
                  <td>{summary.gpu.min}%</td>
                  <td>{summary.gpu.max}%</td>
                  <td>{summary.gpu.stdDev}</td>
                </tr>
                <tr>
                  <td>内存 PSS</td>
                  <td style={{ color: '#ff8844' }}>{summary.memory.avg} MB</td>
                  <td>{summary.memory.min} MB</td>
                  <td>{summary.memory.max} MB</td>
                  <td>{summary.memory.stdDev}</td>
                </tr>
                <tr>
                  <td>温度</td>
                  <td style={{ color: '#ff4466' }}>{summary.temperature.avg}°C</td>
                  <td>{summary.temperature.min}°C</td>
                  <td>{summary.temperature.max}°C</td>
                  <td>{summary.temperature.stdDev}</td>
                </tr>
                <tr>
                  <td>网络延迟</td>
                  <td style={{ color: '#00f0ff' }}>{summary.network.avg} ms</td>
                  <td>{summary.network.min} ms</td>
                  <td>{summary.network.max} ms</td>
                  <td>{summary.network.stdDev}</td>
                </tr>
                <tr>
                  <td>电量消耗</td>
                  <td style={{ color: '#ffcc00' }}>{summary.battery.drain}%</td>
                  <td colSpan={3}>起始 {summary.battery.start}% → 结束 {summary.battery.end}%</td>
                </tr>
                <tr>
                  <td>卡顿率</td>
                  <td style={{ color: '#ff4466' }}>{summary.jank.avgRate}%</td>
                  <td colSpan={3}>最大卡顿率 {summary.jank.maxRate}%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}