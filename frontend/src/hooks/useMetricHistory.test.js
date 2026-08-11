import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useMetricHistory } from './useMetricHistory';

describe('useMetricHistory', () => {
  it('maps unavailable network samples to null instead of zero', () => {
    const sample = {
      fps: { fps: 60 },
      network: { latency: -1 },
    };
    const { result } = renderHook(() => useMetricHistory(sample));

    expect(result.current).toEqual([
      expect.objectContaining({ fps: 60, network: null }),
    ]);
  });
});
