import { describe, expect, it } from 'vitest';
import { formatBatteryStatus, formatSessionLabel, getMetricValue } from './metrics';

describe('metric utilities', () => {
  it('returns null for metrics marked invalid', () => {
    const sample = {
      fps: { fps: 0 },
      _meta: { metrics: { fps: { valid: false } } },
    };

    expect(getMetricValue(sample, 'fps', data => data.fps.fps)).toBeNull();
  });

  it('formats shared battery and session labels', () => {
    expect(formatBatteryStatus('Charging')).toBe('充电中');
    expect(formatSessionLabel({
      packageName: 'com.example.game',
      startTime: '2026-08-11T00:00:00.000Z',
      dataPoints: 12,
    })).toContain('com.example.game');
  });
});
