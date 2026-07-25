import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { io } from 'socket.io-client';
import { Activity, BarChart3, FileText, Play, Square, Cpu, Gauge, Wifi, Thermometer, Battery, Zap, RefreshCw, Smartphone } from 'lucide-react';
import './App.css';
import Dashboard from './components/Dashboard';
import LiveMonitor from './components/LiveMonitor';
import DataCharts from './components/DataCharts';
import ReportGenerator from './components/ReportGenerator';

const socket = io(window.location.origin);

function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const [isCollecting, setIsCollecting] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [currentData, setCurrentData] = useState(null);
  const [lastDataTime, setLastDataTime] = useState(null);
  const [adbStatus, setAdbStatus] = useState({ available: false, checking: true });
  const [packageName, setPackageName] = useState('');
  // 设备管理状态
  const [devices, setDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState('');

  useEffect(() => {
    checkADB();
    socket.on('performance-data', (payload) => {
      setCurrentData(payload.data);
      setLastDataTime(Date.now());
    });
    socket.on('collection-stopped', () => {
      setIsCollecting(false);
      setSessionId(null);
    });
    return () => {
      socket.off('performance-data');
      socket.off('collection-stopped');
    };
  }, []);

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

  // 加载设备列表
  const loadDevices = async () => {
    try {
      const res = await fetch('/api/adb/devices');
      if (!res.ok) throw new Error('无法获取设备');
      const data = await res.json();
      setDevices(data.devices || []);
      if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
      if (!selectedDevice && data.devices && data.devices.length > 0) {
        setSelectedDevice(data.devices[0].id);
      }
    } catch {
      setDevices([]);
    }
  };

  // 选择设备
  const handleSelectDevice = async (deviceId) => {
    try {
      await fetch('/api/adb/select-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      });
      setSelectedDevice(deviceId);
    } catch {}
  };

  // 重启 ADB
  const handleRestartADB = async () => {
    try {
      await fetch('/api/adb/restart-server', { method: 'POST' });
      setTimeout(() => {
        checkADB();
        loadDevices();
      }, 1500);
    } catch {}
  };

  // 初始化时加载设备
  useEffect(() => {
    loadDevices();
  }, []);

  const navItems = [
    { path: '/', icon: <Activity size={18} />, label: '监控面板' },
    { path: '/live', icon: <Gauge size={18} />, label: '实时采集' },
    { path: '/charts', icon: <BarChart3 size={18} />, label: '数据图表' },
    { path: '/report', icon: <FileText size={18} />, label: '测试报告' },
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

        {/* 设备区域 */}
        <div className="sidebar-device">
          <div className="sidebar-device-header">
            <span className="sidebar-device-title">设备</span>
            <button className="sidebar-refresh-btn" onClick={loadDevices} title="刷新">
              <RefreshCw size={12} />
            </button>
          </div>

          <div className="sidebar-adb-status">
            <span className={`status-dot ${adbStatus.checking ? 'idle' : adbStatus.available ? 'active' : 'inactive'}`} />
            <span className="sidebar-adb-text">
              {adbStatus.checking ? '检测中...' : adbStatus.available ? 'ADB 已连接' : 'ADB 未连接'}
            </span>
            {!adbStatus.checking && !adbStatus.available && (
              <button className="sidebar-restart-btn" onClick={handleRestartADB} title="重启 ADB">
                <RefreshCw size={11} />
              </button>
            )}
          </div>

          {devices.length === 0 ? (
            <div className="sidebar-no-device">未检测到设备</div>
          ) : devices.length === 1 ? (
            <div className="sidebar-single-device">
              <Smartphone size={14} />
              <span className="sidebar-device-id">{devices[0].id}</span>
              <span className={`sidebar-device-online ${devices[0].status === 'device' ? 'online' : 'offline'}`}>
                {devices[0].status === 'device' ? '在线' : devices[0].status}
              </span>
            </div>
          ) : (
            <select
              className="sidebar-device-select"
              value={selectedDevice}
              onChange={e => handleSelectDevice(e.target.value)}
            >
              {devices.map(d => (
                <option key={d.id} value={d.id}>
                  {d.isWireless ? 'WiFi' : 'USB'} {d.id} ({d.status === 'device' ? '在线' : d.status})
                </option>
              ))}
            </select>
          )}

          {deviceInfo && (
            <div className="sidebar-device-info">
              <span className="sidebar-device-model">{deviceInfo.brand} {deviceInfo.model}</span>
              <span className="sidebar-device-android">Android {deviceInfo.androidVersion}</span>
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          {isCollecting && (
            <div className="collecting-indicator">
              <div className="collecting-pulse" />
              <span>采集中</span>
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
                  setIsCollecting={setIsCollecting}
                  sessionId={sessionId}
                  setSessionId={setSessionId}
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