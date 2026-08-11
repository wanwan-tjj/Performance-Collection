import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiPost } from '../api';
import { useGameScope } from '../context/GameScopeContext';
import { useDevices } from './useDevices';

vi.mock('../api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../context/GameScopeContext', () => ({ useGameScope: vi.fn() }));

describe('useDevices', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads platform devices and selects the first device by default', async () => {
    const setDevices = vi.fn();
    const setSelectedDevice = vi.fn();
    const setDeviceInfo = vi.fn();
    useGameScope.mockReturnValue({
      platform: 'android',
      devices: [],
      setDevices,
      selectedDevice: '',
      setSelectedDevice,
      setDeviceInfo,
    });
    apiGet.mockResolvedValue({ devices: [{ id: 'device-1' }], deviceInfo: { model: 'Phone' } });
    apiPost.mockResolvedValue({ success: true });

    renderHook(() => useDevices());

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/adb/devices'));
    await waitFor(() => expect(setSelectedDevice).toHaveBeenCalledWith('device-1'));
    expect(apiPost).toHaveBeenCalledWith('/api/adb/select-device', { deviceId: 'device-1' });
    expect(setDevices).toHaveBeenCalledWith([{ id: 'device-1' }]);
    expect(setDeviceInfo).toHaveBeenCalledWith({ model: 'Phone' });
  });

  it('uses iOS device endpoints when platform is ios', async () => {
    const setDevices = vi.fn();
    const setSelectedDevice = vi.fn();
    const setDeviceInfo = vi.fn();
    useGameScope.mockReturnValue({
      platform: 'ios',
      devices: [],
      setDevices,
      selectedDevice: '',
      setSelectedDevice,
      setDeviceInfo,
    });
    apiGet.mockResolvedValue({ devices: [{ id: 'udid-1' }], deviceInfo: { name: 'iPhone 15' } });
    apiPost.mockResolvedValue({ success: true });

    renderHook(() => useDevices());

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/ios/devices'));
    await waitFor(() => expect(setSelectedDevice).toHaveBeenCalledWith('udid-1'));
    expect(apiPost).toHaveBeenCalledWith('/api/ios/select-device', { deviceId: 'udid-1' });
    expect(setDevices).toHaveBeenCalledWith([{ id: 'udid-1' }]);
    expect(setDeviceInfo).toHaveBeenCalledWith({ name: 'iPhone 15' });
  });
});
