import { describe, expect, it } from 'vitest';
import { niceScale } from './niceScale';

describe('niceScale', () => {
  it('picks 1/2/5 steps instead of fractional ticks like 177.1', () => {
    const scale = niceScale(177.1, 179.9, 4);
    expect([1, 2, 5, 10, 0.5, 0.2]).toContain(scale.step);
    expect(scale.values[0]).toBeLessThanOrEqual(177.1);
    expect(scale.values[scale.values.length - 1]).toBeGreaterThanOrEqual(179.9);
    expect(scale.values.length).toBeLessThanOrEqual(24);
    for (const value of scale.values) {
      expect(Number.isFinite(value)).toBe(true);
    }
  });

  it('produces clean integer steps for wide ranges', () => {
    const scale = niceScale(0, 950, 4);
    expect(scale.step).toBe(500);
    expect(scale.values).toEqual([0, 500, 1000]);
    expect(scale.digits).toBe(0);
  });

  it('computes decimal digits for small steps', () => {
    const scale = niceScale(0, 0.9, 4);
    expect(scale.step).toBe(0.5);
    expect(scale.digits).toBe(1);
  });

  it('falls back to a 0..1 unit scale for degenerate or non-finite input', () => {
    for (const args of [[5, 5], [10, 2], [Number.NaN, 5], [0, Number.POSITIVE_INFINITY]] as const) {
      const scale = niceScale(args[0], args[1]);
      expect(scale.min).toBe(0);
      expect(scale.max).toBe(1);
      expect(scale.values).toHaveLength(5);
    }
  });
});
