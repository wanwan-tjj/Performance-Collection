import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet } from '../api';

const IDLE_STATUS = {
  state: 'idle',
  isCollecting: false,
  sessionId: null,
  platform: null,
  packageName: '',
  deviceId: null,
  intervalMs: 1000,
  durationMs: 0,
  record: false,
  startTime: null,
};

const GameScopeContext = createContext(null);

export function GameScopeProvider({ children, socket, restoreStatus = true }) {
  const [platform, setPlatform] = useState(() => localStorage.getItem('gamescope_platform') || 'android');
  const [devices, setDevices] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState('');
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [socketConnected, setSocketConnected] = useState(Boolean(socket?.connected));
  const [collectionStatus, setCollectionStatus] = useState(IDLE_STATUS);
  const [currentData, setCurrentData] = useState(null);
  const [lastDataTime, setLastDataTime] = useState(null);
  const [packageName, setPackageName] = useState('');
  const activeSessionRef = useRef(null);

  useEffect(() => {
    activeSessionRef.current = collectionStatus.sessionId;
  }, [collectionStatus.sessionId]);

  useEffect(() => {
    localStorage.setItem('gamescope_platform', platform);
  }, [platform]);

  useEffect(() => {
    if (!restoreStatus) return;
    apiGet('/api/collect/status')
      .then(status => {
        const restored = {
          ...IDLE_STATUS,
          ...status,
          state: status.state || (status.isCollecting ? 'collecting' : 'idle'),
          sessionId: status.sessionId || null,
        };
        setCollectionStatus(restored);
        if (status.packageName) setPackageName(status.packageName);
        if (status.platform) setPlatform(status.platform);
        if (status.deviceId) setSelectedDevice(status.deviceId);
      })
      .catch(() => {});
  }, [restoreStatus]);

  useEffect(() => {
    if (!socket) return;

    const handleConnect = () => setSocketConnected(true);
    const handleDisconnect = () => setSocketConnected(false);
    const handleData = payload => {
      if (!payload?.sessionId || payload.sessionId !== activeSessionRef.current) return;
      setCurrentData(payload.data);
      setLastDataTime(Date.now());
    };
    const handleStopped = payload => {
      if (!payload?.sessionId || payload.sessionId !== activeSessionRef.current) return;
      activeSessionRef.current = null;
      setCollectionStatus(status => ({ ...status, state: 'idle', isCollecting: false, sessionId: null }));
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleDisconnect);
    socket.on('performance-data', handleData);
    socket.on('collection-stopped', handleStopped);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleDisconnect);
      socket.off('performance-data', handleData);
      socket.off('collection-stopped', handleStopped);
    };
  }, [socket]);

  const value = useMemo(() => ({
    platform,
    setPlatform,
    devices,
    setDevices,
    selectedDevice,
    setSelectedDevice,
    deviceInfo,
    setDeviceInfo,
    socketConnected,
    collectionStatus,
    setCollectionStatus,
    currentData,
    setCurrentData,
    lastDataTime,
    packageName,
    setPackageName,
  }), [
    platform,
    devices,
    selectedDevice,
    deviceInfo,
    socketConnected,
    collectionStatus,
    currentData,
    lastDataTime,
    packageName,
  ]);

  return <GameScopeContext.Provider value={value}>{children}</GameScopeContext.Provider>;
}

export function useGameScope() {
  const context = useContext(GameScopeContext);
  if (!context) throw new Error('useGameScope must be used within GameScopeProvider');
  return context;
}
