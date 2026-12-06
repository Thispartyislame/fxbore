import { describe, expect, it } from 'vitest';
import { createSignalGenerator, dbToGain, measure, renderSignal } from '../src/index.ts';

const SR = 48000;

function zeroCrossings(x: Float32Array): number {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1]! < 0 !== x[i]! < 0) n++;
  return n;
}

describe('test signals', () => {
  it('dbToGain', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-20)).toBeCloseTo(0.1, 12);
  });

  it('sine: right frequency and level', () => {
    const x = renderSignal('sine', SR, SR, { freqHz: 1000, levelDb: -6 });
    expect(zeroCrossings(x)).toBeGreaterThanOrEqual(1999);
    expect(zeroCrossings(x)).toBeLessThanOrEqual(2001);
    const m = measure(x);
    expect(m.peakDb[0]).toBeCloseTo(-6, 2);
    expect(m.rmsDb[0]).toBeCloseTo(-6 - 3.0103, 2);
    expect(m.clipped).toBe(false);
  });

  it('sine is continuous across fill() calls', () => {
    const whole = renderSignal('sine', SR, 256, { freqHz: 440 });
    const gen = createSignalGenerator('sine', SR, { freqHz: 440 });
    const parts = new Float32Array(256);
    gen.fill(parts, 100, 0);
    gen.fill(parts, 156, 100);
    expect([...parts]).toEqual([...whole]);
    gen.reset();
    const again = new Float32Array(256);
    gen.fill(again);
    expect([...again]).toEqual([...whole]);
  });

  it('sweep rises in frequency and restarts', () => {
    const seconds = 1;
    const x = renderSignal('sweep', SR, 2 * SR, { sweep: { startHz: 100, endHz: 10000, seconds } });
    const firstQuarter = zeroCrossings(x.subarray(0, SR / 4));
    const lastQuarter = zeroCrossings(x.subarray((3 * SR) / 4, SR));
    expect(lastQuarter).toBeGreaterThan(firstQuarter * 10);
    // second period identical to the first
    expect([...x.subarray(SR, SR + 64)]).toEqual([...x.subarray(0, 64)]);
  });

  it('sweep end frequency is capped below Nyquist', () => {
    const x = renderSignal('sweep', 8000, 8000, { sweep: { startHz: 20, endHz: 1e6, seconds: 1 } });
    expect(x.every(Number.isFinite)).toBe(true);
  });

  it('impulse: one sample at level per period', () => {
    const x = renderSignal('impulse', 1000, 2500, { impulsePeriodSec: 1, levelDb: 0 });
    const hits = [...x.keys()].filter((i) => x[i] !== 0);
    expect(hits).toEqual([0, 1000, 2000]);
    expect(x[0]).toBe(1);
  });

  it('noise: deterministic, bounded, roughly zero-mean, seed-dependent', () => {
    const a = renderSignal('noise', SR, SR, { levelDb: 0 });
    const b = renderSignal('noise', SR, SR, { levelDb: 0 });
    const c = renderSignal('noise', SR, SR, { levelDb: 0, seed: 42 });
    expect([...a]).toEqual([...b]);
    expect(a[0]).not.toBe(c[0]);
    expect(a.every((v) => v >= -1 && v < 1)).toBe(true);
    const mean = a.reduce((s, v) => s + v, 0) / a.length;
    expect(Math.abs(mean)).toBeLessThan(0.01);
    // uniform white noise: RMS = 1/sqrt(3) ≈ -4.77 dBFS
    expect(measure(a).rmsDb[0]).toBeCloseTo(-4.77, 1);
  });

  it('silence is all zeros', () => {
    expect(renderSignal('silence', SR, 64).every((v) => v === 0)).toBe(true);
  });

  it('rejects a bad sample rate', () => {
    expect(() => createSignalGenerator('sine', 0)).toThrow(RangeError);
  });
});
