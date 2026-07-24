import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { io } from 'socket.io-client';
import { Activity, BarChart3, FileText, Settings, Play, Square, Cpu, Gauge, Wifi, Thermometer, Battery, Zap } from 'lucide-react';
import './App.css';
import Dashboard from './components/Dashboard';
import LiveMonitor from './components/LiveMonitor';
import DataCharts from './components/DataCharts';
import ReportGenerator from './components/ReportGenerator';
import DeviceManager from './components/DeviceManager';

const socket = io(window.location.origin);

function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const [isCollecting, setIsCollecting] = useState(false);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [currentData, setCurrentData] = useState(null);
  const [lastDataTime, setLastDataTime] = useState(null);
  const [adbStatus, setAdbStatus] = useState({ available: false, checking: true });
  // 包名全局同步（localStorage）
  const [packageName, setPackageName] = useState(() => localStorage.getItem('packageName') || '');

  useEffect(() => {
    checkADB();
    socket.on('performance-data', (payload) => {
      setCurrentData(payload.data);
      setLastDataTime(Date.now());
    });
    socket.on('collection-stopped', () => {
      setIsCollecting(false);
      setIsMonitoring(false);
      setSessionId(null);
    });
    return () => {
      socket.off('performance-data');
      socket.off('collection-stopped');
    };
  }, []);

  // 包名变更时持久化到 localStorage
  useEffect(() => {
    localStorage.setItem('packageName', packageName);
  }, [packageName]);

  const checkADB = async () => {
    try {
      const res = await fetch('/api/adb/status');
      if (!res.ok) throw new Error('服务异常');
      const data = await res.json();
      setAdbStatus({ available: data.available, checking: false });
    } catch {
      setAdbStatus({ available: false, checking: false });
    }
  };

  const navItems = [
    { path: '/', icon: <Activity size={18} />, label: '监控面板' },
    { path: '/live', icon: <Gauge size={18} />, label: '实时采集' },
    { path: '/charts', icon: <BarChart3 size={18} />, label: '数据图表' },
    { path: '/report', icon: <FileText size={18} />, label: '测试报告' },
    { path: '/device', icon: <Settings size={18} />, label: '设备管理' },
  ];

  return (
    <div className="app-layout">
      {/* 侧边栏 */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="logo">
            <div className="logo-icon">
              <Zap size={24} />
            </div>
            <div className="logo-text">
              <span className="logo-title">GAMESCOPE</span>
              <span className="logo-subtitle">性能采集系统</span>
            </div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {navItems.map(item => (
            <button
              key={item.path}
              className={`nav-item ${location.pathname === item.path ? 'active' : ''}`}
              onClick={() => navigate(item.path)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span className="nav-label">{item.label}</span>
              {location.pathname === item.path && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="adb-status">
            <span className={`status-dot ${adbStatus.checking ? 'idle' : adbStatus.available ? 'active' : 'inactive'}`} />
            <span className="adb-status-text">
              {adbStatus.checking ? '检测中...' : adbStatus.available ? 'ADB 已连接' : 'ADB 未连接'}
            </span>
          </div>

          {(isCollecting || isMonitoring) && (
            <div className="collecting-indicator">
              <div className="collecting-pulse" />
              <span>{isMonitoring ? '监控中' : '采集中'}</span>
            </div>
          )}
        </div>
      </aside>

      {/* 主内容区 */}
      <main className="main-content">
        <header className="top-bar">
          <div className="top-bar-left">
            <h1 className="page-title">
              {navItems.find(i => i.path === location.pathname)?.label || '监控面板'}
            </h1>
          </div>
          <div className="top-bar-right">
            {deviceInfo && (
              <div className="device-badge">
                <Cpu size={14} />
                <span>{deviceInfo.model}</span>
              </div>
            )}
            {isCollecting && (
              <div className="recording-badge">
                <span className="rec-dot" />
                REC
              </div>
            )}
          </div>
        </header>

        <div className="content-area">
          <Routes>
            <Route
              path="/"
              element={
                <Dashboard
                  currentData={currentData}
                  isCollecting={isCollecting}
                  isMonitoring={isMonitoring}
                  setIsMonitoring={setIsMonitoring}
                  sessionId={sessionId}
                  deviceInfo={deviceInfo}
                  packageName={packageName}
                  setPackageName={setPackageName}
                  lastDataTime={lastDataTime}
                />
              }
            />
            <Route
              path="/live"
              element={
                <LiveMonitor
                  currentData={currentData}
                  isCollecting={isCollecting}
                  sessionId={sessionId}
                  setSessionId={setSessionId}
                  setIsCollecting={setIsCollecting}
                  setDeviceInfo={setDeviceInfo}
                  socket={socket}
                  packageName={packageName}
                  setPackageName={setPackageName}
                  lastDataTime={lastDataTime}
                />
              }
            />
            <Route path="/charts" element={<DataCharts />} />
            <Route path="/report" element={<ReportGenerator />} />
            <Route path="/device" element={<DeviceManager adbStatus={adbStatus} onRefresh={checkADB} />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppContent />
    </BrowserRouter>
  );
}