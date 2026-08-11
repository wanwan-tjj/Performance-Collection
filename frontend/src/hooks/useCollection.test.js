import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiPost } from '../api';
import { useGameScope } from '../context/GameScopeContext';
import { useCollection } from './useCollection';

vi.mock('../api', () => ({ apiPost: vi.fn() }));
vi.mock('../context/GameScopeContext', () => ({ useGameScope: vi.fn() }));

describe('useCollection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('starts collection with shared platform, package and selected device', async () => {
    const setCollectionStatus = vi.fn();
    const setDeviceInfo = vi.fn();
    useGameScope.mockReturnValue({
      platform: 'android',
      selectedDevice: 'device-1',
      packageName: ' com.example.game ',
      socketConnected: true,
      collectionStatus: { isCollecting: false },
      setCollectionStatus,
      setDeviceInfo,
    });
    apiPost.mockResolvedValue({ sessionId: 'session-1', deviceInfo: { model: 'Phone' }, record: true });

    const { result } = renderHook(() => useCollection());
    await act(() => result.current.start({ intervalMs: 1000, durationMs: 30000, record: true }));

    expect(apiPost).toHaveBeenCalledWith('/api/collect/start', {
      packageName: 'com.example.game',
      platform: 'android',
      deviceId: 'device-1',
      intervalMs: 1000,
      durationMs: 30000,
      record: true,
    });
    expect(setCollectionStatus).toHaveBeenCalledWith(expect.objectContaining({
      isCollecting: true,
      sessionId: 'session-1',
    }));
  });
});
