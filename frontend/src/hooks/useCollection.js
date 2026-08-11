import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiPost } from '../api';
import { useGameScope } from '../context/GameScopeContext';

export function useCollection() {
  const {
    platform,
    selectedDevice,
    packageName,
    socketConnected,
    collectionStatus,
    setCollectionStatus,
    setDeviceInfo,
  } = useGameScope();
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!collectionStatus.isCollecting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [collectionStatus.isCollecting]);

  const start = useCallback(async ({ intervalMs = 1000, durationMs = 0, record = false } = {}) => {
    const normalizedPackage = packageName.trim();
    if (!normalizedPackage) {
      const requestError = new Error('请输入游戏包名');
      setError(requestError.message);
      throw requestError;
    }
    if (!socketConnected) {
      const requestError = new Error('WebSocket 未连接，请确认后端已启动');
      setError(requestError.message);
      throw requestError;
    }

    setError('');
    try {
      const data = await apiPost('/api/collect/start', {
        packageName: normalizedPackage,
        platform,
        deviceId: selectedDevice || undefined,
        intervalMs,
        durationMs,
        record,
      });
      const status = {
        state: 'collecting',
        isCollecting: true,
        sessionId: data.sessionId,
        platform,
        packageName: normalizedPackage,
        deviceId: selectedDevice || null,
        intervalMs,
        durationMs: data.durationMs ?? durationMs,
        record: data.record ?? record,
        startTime: data.startTime || new Date().toISOString(),
      };
      setCollectionStatus(status);
      if (data.deviceInfo) setDeviceInfo(data.deviceInfo);
      return data;
    } catch (requestError) {
      setError(requestError.message || '启动采集失败');
      throw requestError;
    }
  }, [packageName, platform, selectedDevice, setCollectionStatus, setDeviceInfo, socketConnected]);

  const stop = useCallback(async () => {
    setError('');
    try {
      await apiPost('/api/collect/stop');
      setCollectionStatus(status => ({ ...status, state: 'idle', isCollecting: false, sessionId: null }));
    } catch (requestError) {
      setError(requestError.message || '停止采集失败');
      throw requestError;
    }
  }, [setCollectionStatus]);

  const timing = useMemo(() => {
    if (!collectionStatus.isCollecting) return { elapsed: 0, remaining: 0 };
    const startedAt = collectionStatus.startTime ? new Date(collectionStatus.startTime).getTime() : now;
    const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
    const duration = Math.floor((collectionStatus.durationMs || 0) / 1000);
    return { elapsed, remaining: duration > 0 ? Math.max(0, duration - elapsed) : 0 };
  }, [collectionStatus, now]);

  return {
    ...collectionStatus,
    error,
    start,
    stop,
    elapsed: timing.elapsed,
    remaining: timing.remaining,
  };
}
