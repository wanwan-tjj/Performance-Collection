import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet } from '../api';
import { useSessions } from './useSessions';

vi.mock('../api', () => ({ apiGet: vi.fn() }));

describe('useSessions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('selects the newest session and loads its summary and data', async () => {
    apiGet.mockImplementation(url => {
      if (url === '/api/sessions') return Promise.resolve([{ id: 'old' }, { id: 'new' }]);
      if (url === '/api/sessions/new/summary') return Promise.resolve({ dataPoints: 1 });
      if (url === '/api/sessions/new/data') return Promise.resolve([{ fps: { fps: 60 } }]);
      return Promise.reject(new Error(`unexpected ${url}`));
    });

    const { result } = renderHook(() => useSessions({ includeData: true }));

    await waitFor(() => expect(result.current.selectedSession).toBe('new'));
    await waitFor(() => expect(result.current.summary).toEqual({ dataPoints: 1 }));
    expect(result.current.sessionData).toHaveLength(1);
  });
});
