import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { io } from 'socket.io-client';
import { Activity, BarChart3, FileText, Cpu, Gauge, Zap, RefreshCw, Smartphone, Settings } from 'lucide-react';
import './App.css';
import Dashboard from './components/Dashboard';
import LiveMonitor from './components/LiveMonitor';
import DataCharts from './components/DataCharts';
import ReportGenerator from './components/ReportGenerator';
import DeviceManager from './components/DeviceManager';
import { apiGet, apiPost } from './api';
import { GameScopeProvider, useGameScope } from './context/GameScopeContext';
import { useDevices } from './hooks/useDevices';

const socket = io(window.location.origin);

function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    platform,
    setPlatform,
    selectedDevice,
    deviceInfo,
    collectionStatus,
  } = useGameScope();
  const { devices, selectDevice, refresh: loadDevices } = useDevices();
  const [adbStatus, setAdbStatus] = useState({ available: false, checking: true });
  const [adbError, setAdbError] = useState('');
  const [iosStatus, setIosStatus] = useState({ available: false, checking: true });
  const isCollecting = collectionStatus.isCollecting;

  const checkADB = async () => {
    try {
      const data = await apiGet('/api/adb/status');
      setAdbStatus({ available: data.available, checking: false });
      setAdbError(data.available ? '' : (data.error || 'ADB 不可用'));
    } catch {
      setAdbStatus({ available: false, checking: false });
      setAdbError('无法连接后端服务');
    }
  };

  const checkIOS = async () => {
    try {
      const data = await apiGet('/api/ios/status');
      setIosStatus({ available: data.available, checking: false });
    } catch {
      setIosStatus({ available: false, checking: false });
    }
  };

  useEffect(() => {
    checkADB();
    checkIOS();
  }, []);

  const handleRestartADB = async () => {
    try {
      await apiPost('/api/adb/restart-server');
      setTimeout(() => {
        checkADB();
        loadDevices();
      }, 1500);
    } catch {
      setAdbError('ADB 重启失败');
    }
  };

  const handlePlatformChange = newPlatform => {
    if (!isCollecting) setPlatform(newPlatform);
  };

  const navItems = [
    { path: '/', icon: <Activity size={18} />, label: '监控面板' },
    { path: '/live', icon: <Gauge size={18} />, label: '实时采集' },
    { path: '/charts', icon: <BarChart3 size={18} />, label: '数据图表' },
    { path: '/report', icon: <FileText size={18} />, label: '测试报告' },
    { path: '/devices', icon: <Settings size={18} />, label: '设备管理' },
  ];

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="logo">
            <div className="logo-icon"><Zap size={24} /></div>
            <div className="logo-text">
              <span className="logo-title">GAMESCOPE</span>
              <span className="logo-subtitle">Performance Collection</span>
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

        <div className="sidebar-platform">
          <div className="sidebar-device-header"><span className="sidebar-device-title">平台</span></div>
          <div className="platform-switch">
            <button
              className={`platform-btn ${platform === 'android' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('android')}
              disabled={isCollecting}
            >
              <Smartphone size={14} /> Android
            </button>
            <button
              className={`platform-btn ${platform === 'ios' ? 'active' : ''}`}
              onClick={() => handlePlatformChange('ios')}
              disabled={isCollecting}
            >
              <Smartphone size={14} /> iOS
            </button>
          </div>
        </div>

        <div className="sidebar-device">
          <div className="sidebar-device-header">
            <span className="sidebar-device-title">设备</span>
            <button className="sidebar-refresh-btn" onClick={loadDevices} title="刷新">
              <RefreshCw size={12} />
            </button>
          </div>

          {platform === 'android' && (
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
          )}
          {adbError && !adbStatus.checking && !adbStatus.available && <div className="sidebar-adb-error">{adbError}</div>}

          {platform === 'ios' && (
            <div className="sidebar-adb-status">
              <span className={`status-dot ${iosStatus.checking ? 'idle' : iosStatus.available ? 'active' : 'inactive'}`} />
              <span className="sidebar-adb-text">
                {iosStatus.checking ? '检测中...' : iosStatus.available ? 'tidevice 就绪' : 'tidevice 不可用'}
              </span>
            </div>
          )}

          {devices.length === 0 ? (
            <div className="sidebar-no-device">未检测到设备</div>
          ) : devices.length === 1 ? (
            <div className="sidebar-single-device">
              <Smartphone size={14} />
              <span className="sidebar-device-id">{devices[0].id}</span>
              <span className={`sidebar-device-online ${devices[0].status === 'device' || devices[0].status === 'connected' ? 'online' : 'offline'}`}>
                {devices[0].status === 'device' || devices[0].status === 'connected' ? '在线' : devices[0].status}
              </span>
            </div>
          ) : (
            <select
              className="sidebar-device-select"
              value={selectedDevice}
              onChange={event => selectDevice(event.target.value)}
              disabled={isCollecting}
            >
              {devices.map(device => (
                <option key={device.id} value={device.id}>
                  {device.isWireless ? 'WiFi' : device.connType === 'usb' ? 'USB' : ''} {device.id}
                  {device.status === 'device' || device.status === 'connected' ? ' (在线)' : ` (${device.status})`}
                </option>
              ))}
            </select>
          )}

          {deviceInfo && (
            <div className="sidebar-device-info">
              <span className="sidebar-device-model">
                {deviceInfo.brand ? `${deviceInfo.brand} ` : ''}{deviceInfo.model || deviceInfo.name || ''}
              </span>
              <span className="sidebar-device-android">
                {platform === 'ios' ? `iOS ${deviceInfo.iosVersion || ''}` : `Android ${deviceInfo.androidVersion || ''}`}
              </span>
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          {isCollecting && (
            <div className="collecting-indicator">
              <div className="collecting-pulse" />
              <span>采集运行中</span>
            </div>
          )}
        </div>
      </aside>

      <main className="main-content">
        <header className="top-bar">
          <div className="top-bar-left">
            <h1 className="page-title">{navItems.find(item => item.path === location.pathname)?.label || 'Monitor'}</h1>
          </div>
          <div className="top-bar-right">
            {deviceInfo && (
              <div className="device-badge"><Cpu size={14} /><span>{deviceInfo.model || deviceInfo.name}</span></div>
            )}
            {isCollecting && <div className="recording-badge"><span className="rec-dot" />REC</div>}
          </div>
        </header>

        <div className="content-area">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/live" element={<LiveMonitor />} />
            <Route path="/charts" element={<DataCharts />} />
            <Route path="/report" element={<ReportGenerator />} />
            <Route path="/devices" element={<DeviceManager platform={platform} adbStatus={adbStatus} iosStatus={iosStatus} onRefresh={loadDevices} />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <GameScopeProvider socket={socket}>
        <AppContent />
      </GameScopeProvider>
    </BrowserRouter>
  );
}
