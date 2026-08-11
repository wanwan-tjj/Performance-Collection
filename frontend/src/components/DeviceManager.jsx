import { useState, useEffect } from 'react';
import { Monitor, Smartphone, Cpu, Wifi, RefreshCw, CheckCircle, XCircle, AlertCircle, Info, Plug, Radio, Unplug, Apple } from 'lucide-react';
import './DeviceManager.css';

export default function DeviceManager({ platform = 'android', adbStatus, iosStatus, onRefresh }) {
  const [devices, setDevices] = useState([]);
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [wirelessIP, setWirelessIP] = useState('');
  const [wirelessPort, setWirelessPort] = useState('5555');
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState('');
  const [selectedDevice, setSelectedDevice] = useState('');

  const isIos = platform === 'ios';
  const devicesUrl = isIos ? '/api/ios/devices' : '/api/adb/devices';
  const selectUrl = isIos ? '/api/ios/select-device' : '/api/adb/select-device';

  const isOnline = device => isIos ? device.status === 'connected' : device.status === 'device';

  useEffect(() => {
    setLoading(true);
    setDevices([]);
    setSelectedDevice('');
    setDeviceInfo(null);
    setConnectMsg('');
    fetch(devicesUrl)
      .then(res => {
        if (!res.ok) throw new Error('无法获取设备');
        return res.json();
      })
      .then(data => {
        setDevices(data.devices || []);
        if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
      })
      .catch(() => setDevices([]))
      .finally(() => setLoading(false));
  }, [devicesUrl]);

  const handleRefresh = () => {
    setLoading(true);
    fetch(devicesUrl)
      .then(res => {
        if (!res.ok) throw new Error('无法获取设备');
        return res.json();
      })
      .then(data => {
        setDevices(data.devices || []);
        if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
      })
      .catch(() => setDevices([]))
      .finally(() => setLoading(false));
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
        handleRefresh();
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
      handleRefresh();
      setConnectMsg('');
    } catch (err) {
      setConnectMsg(err.message || '断开失败');
    }
  };

  const handleSelectDevice = async (deviceId) => {
    try {
      const res = await fetch(selectUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      });
      if (!res.ok) throw new Error('选择失败');
      setSelectedDevice(deviceId);
      setConnectMsg('');
    } catch (err) {
      setConnectMsg(err.message || '选择失败');
    }
  };

  return (
    <div className="device-manager">
      {/* 平台服务状态 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Monitor size={20} />
          </div>
          <div>
            <h3>{isIos ? 'tidevice 服务状态' : 'ADB 服务状态'}</h3>
            <p>{isIos ? 'iOS 设备连接状态（tidevice）' : 'Android Debug Bridge 连接状态'}</p>
          </div>
          <button className="cyber-button" onClick={handleRefresh}>
            <RefreshCw size={14} /> 刷新
          </button>
        </div>
        <div className="status-grid">
          <div className="status-item">
            <span className="status-label">{isIos ? 'tidevice 服务' : 'ADB 服务'}</span>
            {isIos ? (
              <span className={`status-value ${iosStatus?.checking ? 'idle' : iosStatus?.available ? 'active' : 'inactive'}`}>
                {iosStatus?.checking ? (
                  <><RefreshCw size={14} className="spin" /> 检测中</>
                ) : iosStatus?.available ? (
                  <><CheckCircle size={14} /> 就绪</>
                ) : (
                  <><XCircle size={14} /> 不可用</>
                )}
              </span>
            ) : (
              <span className={`status-value ${adbStatus?.checking ? 'idle' : adbStatus?.available ? 'active' : 'inactive'}`}>
                {adbStatus?.checking ? (
                  <><RefreshCw size={14} className="spin" /> 检测中</>
                ) : adbStatus?.available ? (
                  <><CheckCircle size={14} /> 已连接</>
                ) : (
                  <><XCircle size={14} /> 未连接</>
                )}
              </span>
            )}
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

      {/* 无线调试（仅 Android） */}
      {!isIos && (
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
      )}

      {/* 设备列表 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Smartphone size={20} />
          </div>
          <div>
            <h3>已连接设备</h3>
            <p>{isIos ? '通过 tidevice 连接的 iOS 设备列表' : '通过 ADB 连接的设备列表'}</p>
          </div>
        </div>

        {loading ? (
          <div className="loading-row">加载中...</div>
        ) : devices.length === 0 ? (
          <div className="empty-row">
            <AlertCircle size={20} color="#ffcc00" />
            <span>未检测到设备</span>
            <p>{isIos ? '请通过 USB 连接 iOS 设备并点击信任' : '请通过 USB 或无线方式连接设备'}</p>
          </div>
        ) : (
          <div className="device-list">
            {devices.map(device => (
              <div key={device.id} className={`device-item glass-panel ${selectedDevice === device.id ? 'selected' : ''}`}>
                <div className="device-item-header">
                  {isIos ? <Apple size={18} color="#00f0ff" /> : device.isWireless ? <Wifi size={18} color="#8b5cf6" /> : <Smartphone size={18} color="#00f0ff" />}
                  <span className="device-id">{device.id}</span>
                  <span className="device-type-tag">{isIos ? 'USB' : device.isWireless ? '无线' : 'USB'}</span>
                  <span className={`device-online ${isOnline(device) ? 'online' : 'offline'}`}>
                    {isOnline(device) ? '在线' : device.status}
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
                  {!isIos && device.isWireless && (
                    <button className="cyber-button small danger" onClick={() => handleDisconnectWireless(device.id)}>
                      <Unplug size={12} /> 断开
                    </button>
                  )}
                </div>
                {deviceInfo && (
                  <div className="device-item-info">
                    <div className="info-row">
                      <Info size={12} />
                      <span>{isIos ? (deviceInfo.name || deviceInfo.model) : `${deviceInfo.brand || ''} ${deviceInfo.model || ''}`.trim()}</span>
                    </div>
                    <div className="info-row">
                      <Cpu size={12} />
                      <span>
                        {isIos
                          ? `iOS ${deviceInfo.iosVersion || ''}${deviceInfo.productType ? ` (${deviceInfo.productType})` : ''}`
                          : `Android ${deviceInfo.androidVersion || ''}${deviceInfo.sdkVersion ? ` (SDK ${deviceInfo.sdkVersion})` : ''}`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 连接指南 */}
      <div className="device-section glass-panel">
        <div className="device-section-header">
          <div className="section-icon">
            <Info size={20} />
          </div>
          <div>
            <h3>连接指南</h3>
            <p>{isIos ? 'iOS 设备连接步骤' : '小米设备连接步骤'}</p>
          </div>
        </div>
        {isIos ? (
          <div className="guide-steps">
            <div className="guide-step">
              <div className="step-number">1</div>
              <div>
                <strong>安装 iTunes</strong>
                <p>提供 Apple Mobile Device Support 驱动（usbmuxd），iOS USB 连接必需</p>
              </div>
            </div>
            <div className="guide-step">
              <div className="step-number">2</div>
              <div>
                <strong>连接并信任</strong>
                <p>USB 数据线连接 iPhone，解锁后在弹窗中点击「信任此电脑」</p>
              </div>
            </div>
            <div className="guide-step">
              <div className="step-number">3</div>
              <div>
                <strong>选择目标设备</strong>
                <p>在设备列表中点击「选择」，确保单台或多台时不冲突</p>
              </div>
            </div>
            <div className="guide-step">
              <div className="step-number">4</div>
              <div>
                <strong>输入 Bundle ID 采集</strong>
                <p>在包名输入框填写被测 App 的 Bundle ID（如 com.tencent.sgame）</p>
              </div>
            </div>
          </div>
        ) : (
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
        )}
      </div>
    </div>
  );
}
