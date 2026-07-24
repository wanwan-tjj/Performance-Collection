import { useState, useEffect } from 'react';
import { Monitor, Smartphone, Cpu, Wifi, WifiOff, RefreshCw, CheckCircle, XCircle, AlertCircle, Info, Plug, Radio, Unplug } from 'lucide-react';
import './DeviceManager.css';

export default function DeviceManager({ adbStatus, onRefresh }) {
  const [devices, setDevices] = useState([]);
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [wirelessIP, setWirelessIP] = useState('');
  const [wirelessPort, setWirelessPort] = useState('5555');
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState('');
  const [selectedDevice, setSelectedDevice] = useState('');

  useEffect(() => { loadDeviceInfo(); }, []);

  const loadDeviceInfo = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/adb/devices');
      if (!res.ok) throw new Error('无法获取设备');
      const data = await res.json();
      setDevices(data.devices || []);
      if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
    } catch {
      setDevices([]);
    }
    setLoading(false);
  };

  const handleRefresh = () => {
    loadDeviceInfo();
    if (onRefresh) onRefresh();
  };

  const handleConnectWireless = async () => {
    if (!wirelessIP.trim()) return;
    setConnecting(true);
    setConnectMsg('');
    try {
      const res = await fetch('/api/adb/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: wirelessIP.trim(), port: parseInt(wirelessPort) || 5555 }),
      });
      if (!res.ok) throw new Error('连接失败');
      const data = await res.json();
      setConnectMsg(data.success ? `已连接: ${data.message}` : `失败: ${data.message}`);
      if (data.success) {
        if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
        setSelectedDevice(data.deviceId);
        loadDeviceInfo();
      }
    } catch {
      setConnectMsg('连接失败，请检查网络');
    }
    setConnecting(false);
  };

  const handleDisconnectWireless = async (deviceId) => {
    const [ip, port] = deviceId.split(':');
    try {
      const res = await fetch('/api/adb/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip, port: parseInt(port) || 5555 }),
      });
      if (!res.ok) throw new Error('断开失败');
      if (selectedDevice === deviceId) setSelectedDevice('');
      loadDeviceInfo();
    } catch {}
  };

  const handleSelectDevice = async (deviceId) => {
    try {
      const res = await fetch('/api/adb/select-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      });
      if (!res.ok) throw new Error('选择失败');
      setSelectedDevice(deviceId);
    } catch {}
  };

  return (
    <div className="device-manager">
      {/* ADB 状态 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Monitor size={20} />
          </div>
          <div>
            <h3>ADB 服务状态</h3>
            <p>Android Debug Bridge 连接状态</p>
          </div>
          <button className="cyber-button" onClick={handleRefresh}>
            <RefreshCw size={14} /> 刷新
          </button>
        </div>
        <div className="status-grid">
          <div className="status-item">
            <span className="status-label">ADB 服务</span>
            <span className={`status-value ${adbStatus.checking ? 'idle' : adbStatus.available ? 'active' : 'inactive'}`}>
              {adbStatus.checking ? (
                <><RefreshCw size={14} className="spin" /> 检测中</>
              ) : adbStatus.available ? (
                <><CheckCircle size={14} /> 已连接</>
              ) : (
                <><XCircle size={14} /> 未连接</>
              )}
            </span>
          </div>
          <div className="status-item">
            <span className="status-label">已连接设备</span>
            <span className="status-value">
              <Smartphone size={14} />
              {devices.length} 台
            </span>
          </div>
          {selectedDevice && (
            <div className="status-item">
              <span className="status-label">当前设备</span>
              <span className="status-value" style={{ color: '#00ff88' }}>
                <CheckCircle size={14} />
                {selectedDevice}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 无线调试 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Radio size={20} />
          </div>
          <div>
            <h3>无线调试</h3>
            <p>通过 WiFi 连接设备（需先 USB 授权一次）</p>
          </div>
        </div>
        <div className="wireless-form">
          <div className="wireless-inputs">
            <input
              className="cyber-input"
              placeholder="设备 IP 地址，如 192.168.1.100"
              value={wirelessIP}
              onChange={e => setWirelessIP(e.target.value)}
            />
            <input
              className="cyber-input"
              style={{ width: 100 }}
              placeholder="端口"
              value={wirelessPort}
              onChange={e => setWirelessPort(e.target.value)}
            />
            <button className="cyber-button" onClick={handleConnectWireless} disabled={connecting}>
              <Wifi size={14} /> {connecting ? '连接中...' : '连接'}
            </button>
          </div>
          {connectMsg && (
            <div className={`connect-msg ${connectMsg.startsWith('已连接') ? 'success' : 'error'}`}>
              {connectMsg}
            </div>
          )}
          <div className="wireless-hint">
            先在设备上开启"无线调试"：设置 → 开发者选项 → 无线调试 → 使用配对码配对，然后输入设备 IP 连接
          </div>
        </div>
      </div>

      {/* 设备列表 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Smartphone size={20} />
          </div>
          <div>
            <h3>已连接设备</h3>
            <p>通过 ADB 连接的设备列表</p>
          </div>
        </div>

        {loading ? (
          <div className="loading-row">加载中...</div>
        ) : devices.length === 0 ? (
          <div className="empty-row">
            <AlertCircle size={20} color="#ffcc00" />
            <span>未检测到设备</span>
            <p>请通过 USB 或无线方式连接设备</p>
          </div>
        ) : (
          <div className="device-list">
            {devices.map(device => (
              <div key={device.id} className={`device-item glass-panel ${selectedDevice === device.id ? 'selected' : ''}`}>
                <div className="device-item-header">
                  {device.isWireless ? <Wifi size={18} color="#8b5cf6" /> : <Smartphone size={18} color="#00f0ff" />}
                  <span className="device-id">{device.id}</span>
                  <span className="device-type-tag">{device.isWireless ? '无线' : 'USB'}</span>
                  <span className={`device-online ${device.status === 'device' ? 'online' : 'offline'}`}>
                    {device.status === 'device' ? '在线' : device.status}
                  </span>
                </div>
                <div className="device-item-actions">
                  <button
                    className={`cyber-button small ${selectedDevice === device.id ? 'success' : ''}`}
                    onClick={() => handleSelectDevice(device.id)}
                  >
                    {selectedDevice === device.id ? <CheckCircle size={12} /> : <Plug size={12} />}
                    {selectedDevice === device.id ? '已选中' : '选择'}
                  </button>
                  {device.isWireless && (
                    <button className="cyber-button small danger" onClick={() => handleDisconnectWireless(device.id)}>
                      <Unplug size={12} /> 断开
                    </button>
                  )}
                </div>
                {deviceInfo && (
                  <div className="device-item-info">
                    <div className="info-row">
                      <Info size={12} />
                      <span>{deviceInfo.brand} {deviceInfo.model}</span>
                    </div>
                    <div className="info-row">
                      <Cpu size={12} />
                      <span>Android {deviceInfo.androidVersion} (SDK {deviceInfo.sdkVersion})</span>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 使用说明 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Info size={20} />
          </div>
          <div>
            <h3>连接指南</h3>
            <p>小米设备连接步骤</p>
          </div>
        </div>
        <div className="guide-steps">
          <div className="guide-step">
            <div className="step-number">1</div>
            <div>
              <strong>开启开发者选项</strong>
              <p>设置 → 我的设备 → 全部参数 → 连续点击 "MIUI版本" 7次</p>
            </div>
          </div>
          <div className="guide-step">
            <div className="step-number">2</div>
            <div>
              <strong>开启 USB/WiFi 调试</strong>
              <p>设置 → 更多设置 → 开发者选项 → 开启 "USB调试" 和 "无线调试"</p>
            </div>
          </div>
          <div className="guide-step">
            <div className="step-number">3</div>
            <div>
              <strong>连接设备</strong>
              <p>USB：直接插线并授权 | WiFi：输入设备 IP 地址，点击无线连接</p>
            </div>
          </div>
          <div className="guide-step">
            <div className="step-number">4</div>
            <div>
              <strong>选择目标设备</strong>
              <p>在设备列表中点击"选择"，确保多设备时不冲突</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}