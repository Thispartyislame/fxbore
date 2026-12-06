import { describe, expect, it } from 'vitest';
import { METER_FLOOR_DB, MeterAccumulator, gainToDb, measure } from '../src/index.ts';

describe('meter', () => {
  it('gainToDb floors silence instead of returning -Infinity', () => {
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 4);
    expect(gainToDb(0)).toBe(METER_FLOOR_DB);
    expect(gainToDb(1e-9)).toBe(METER_FLOOR_DB);
  });

  it('measures peak and RMS per channel', () => {
    const l = new Float32Array([0.5, -0.5, 0.5, -0.5]);
    const r = new Float32Array([0, 0, 0, -0.25]);
    const m = measure(l, r);
    expect(m.peakDb[0]).toBeCloseTo(-6.0206, 3);
    expect(m.rmsDb[0]).toBeCloseTo(-6.0206, 3);
    expect(m.peakDb[1]).toBeCloseTo(-12.0412, 3);
    expect(m.rmsDb[1]).toBeCloseTo(20 * Math.log10(Math.sqrt(0.0625 / 4)), 3);
    expect(m.clipped).toBe(false);
  });

  it('flags clipping at full scale, on either channel, and on NaN', () => {
    expect(measure(new Float32Array([0, 1])).clipped).toBe(true);
    expect(measure(new Float32Array([0]), new Float32Array([-1.5])).clipped).toBe(true);
    expect(measure(new Float32Array([0.94])).clipped).toBe(false);
    expect(measure(new Float32Array([0.95])).clipped).toBe(true);
    expect(measure(new Float32Array([NaN])).clipped).toBe(true);
  });

  it('silence reads as the floor', () => {
    const m = measure(new Float32Array(16));
    expect(m).toEqual({
      peakDb: [METER_FLOOR_DB, METER_FLOOR_DB],
      rmsDb: [METER_FLOOR_DB, METER_FLOOR_DB],
      clipped: false,
    });
  });

  it('accumulates across blocks with offsets and resets', () => {
    const acc = new MeterAccumulator();
    const a = new Float32Array([0.1, 0.2, 0.9, 0.3]);
    acc.add(a, a, 2, 0);
    expect(acc.frames).toBe(2);
    expect(acc.read().peakDb[0]).toBeCloseTo(gainToDb(0.2), 5);
    acc.add(a, a, 2, 2);
    expect(acc.read().peakDb[0]).toBeCloseTo(gainToDb(0.9), 5);
    expect(acc.read().rmsDb[0]).toBeCloseTo(measure(a).rmsDb[0], 5);
    acc.reset();
    expect(acc.frames).toBe(0);
    expect(acc.read().peakDb[0]).toBe(METER_FLOOR_DB);
  });
});
