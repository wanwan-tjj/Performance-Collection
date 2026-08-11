import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GameScopeProvider, useGameScope } from './GameScopeContext';

function createSocket() {
  const listeners = new Map();
  return {
    connected: true,
    on: vi.fn((event, handler) => listeners.set(event, handler)),
    off: vi.fn((event) => listeners.delete(event)),
    emitEvent(event, payload) {
      listeners.get(event)?.(payload);
    },
  };
}

describe('GameScopeContext socket filtering', () => {
  it('accepts data and stop events only for the active session', async () => {
    const socket = createSocket();
    const wrapper = ({ children }) => (
      <GameScopeProvider socket={socket} restoreStatus={false}>{children}</GameScopeProvider>
    );
    const { result } = renderHook(() => useGameScope(), { wrapper });

    act(() => result.current.setCollectionStatus({
      state: 'collecting',
      isCollecting: true,
      sessionId: 'active',
    }));

    act(() => socket.emitEvent('performance-data', { sessionId: 'old', data: { fps: { fps: 1 } } }));
    expect(result.current.currentData).toBeNull();

    act(() => socket.emitEvent('performance-data', { sessionId: 'active', data: { fps: { fps: 60 } } }));
    await waitFor(() => expect(result.current.currentData.fps.fps).toBe(60));

    act(() => socket.emitEvent('collection-stopped', { sessionId: 'old' }));
    expect(result.current.collectionStatus.isCollecting).toBe(true);

    act(() => socket.emitEvent('collection-stopped', { sessionId: 'active' }));
    await waitFor(() => expect(result.current.collectionStatus.isCollecting).toBe(false));
  });
});
