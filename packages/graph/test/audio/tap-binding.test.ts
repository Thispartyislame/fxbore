/**
 * A time setting on tap tempo is the tapped time, exactly (ADR-023): taps P apart give P, clamped to the setting's
 * range, whatever the binding's range or the hidden Tap Tempo's Longest time. Before, the setting was
 * lo + (R - lo) * P / R (lo the setting's min, R the Longest time), so a 20 ms comb came out 20.6 ms and a
 * 2000 ms Release followed the tap at (680 - 10) / 680 of the tapped time. Release, Delay Time and more rates
 * and spacings: tap-tempo.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { c, FS, run } from './harness.ts';
import { chainOf } from './bindable-harness.ts';

const tapBinding = (min: number, max: number): ParamBinding => ({
  kind: 'tap',
  min,
  max,
  curve: 'linear',
  smoothingMs: 0,
  invert: false,
});

/** Two tap presses `period` samples apart, from sample 100. */
const taps = (period: number) => [
  { at: 100, set: { tap: true } },
  { at: 200, set: { tap: false } },
  { at: 100 + period, set: { tap: true } },
  { at: 200 + period, set: { tap: false } },
];

describe('a time on tap tempo is the tapped time', () => {
  it('Comb Time (1..25 ms): taps 20 ms apart give a 20 ms comb', () => {
    const period = Math.round(0.02 * FS); // 960 samples
    const start = 2000;
    const n = start + 2000;
    const out = run(chainOf('time.comb', { time: tapBinding(1, 25), feedback: c(50) }), {
      n,
      left: (i) => (i === start ? 0.5 : 0),
      controls: taps(period),
    }).l;
    // The direct impulse, then the first echo D samples later (y = x + g * y[n - D]).
    let echo = -1;
    for (let i = start + 1; i < n; i++)
      if (Math.abs(out[i]!) > 0.05) {
        echo = i - start;
        break;
      }
    console.log(`time.comb on tap, taps ${period} samples apart: first echo after ${echo} samples`);
    // Before: 1 + 49 * 20 / 50 = 20.6 ms (989 samples).
    expect(Math.abs(echo - period)).toBeLessThanOrEqual(1);
  });
});
