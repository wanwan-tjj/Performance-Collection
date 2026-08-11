import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../api';
import { useGameScope } from '../context/GameScopeContext';

export function useDevices() {
  const {
    platform,
    devices,
    setDevices,
    selectedDevice,
    setSelectedDevice,
    setDeviceInfo,
  } = useGameScope();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const devicesUrl = platform === 'ios' ? '/api/ios/devices' : '/api/adb/devices';
  const selectUrl = platform === 'ios' ? '/api/ios/select-device' : '/api/adb/select-device';

  const selectDevice = useCallback(async deviceId => {
    if (!deviceId) {
      setSelectedDevice('');
      return;
    }
    await apiPost(selectUrl, { deviceId });
    setSelectedDevice(deviceId);
  }, [selectUrl, setSelectedDevice]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await apiGet(devicesUrl);
      const nextDevices = Array.isArray(data.devices) ? data.devices : [];
      setDevices(nextDevices);
      setDeviceInfo(data.deviceInfo || null);
      const currentExists = nextDevices.some(device => device.id === selectedDevice);
      if (!currentExists && nextDevices[0]) await selectDevice(nextDevices[0].id);
      if (!nextDevices.length) setSelectedDevice('');
    } catch (requestError) {
      setDevices([]);
      setSelectedDevice('');
      setDeviceInfo(null);
      setError(requestError.message || '无法获取设备列表');
    } finally {
      setLoading(false);
    }
  }, [devicesUrl, selectDevice, selectedDevice, setDeviceInfo, setDevices, setSelectedDevice]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { devices, selectedDevice, selectDevice, refresh, loading, error };
}
