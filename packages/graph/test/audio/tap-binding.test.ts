/**
 * A time setting on tap tempo follows the tapped time (lowering: control.tap's Longest time R = the binding's max,
 * shape 0..R, so the setting is lo + (R - lo) * P / R for taps P apart, lo the param's min, as for every tap
 * binding). control.tap's Longest time only goes from 50 to 680 ms, so a binding whose max is outside that range
 * used to be clamped on one side only: the hidden tap divided by the clamped time while the shape still spread
 * 0..1 over the binding's own max, so the setting followed the tap at the wrong slope (a 2000 ms Release 2.9x
 * too long; a 25 ms Comb Time half as long).
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { lower } from '../../src/index.ts';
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

describe('a time on tap tempo follows the tapped time', () => {
  it('Comb Time (1..25 ms, under the tap block’s 50 ms floor): taps 20 ms apart give a 20 ms comb', () => {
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
    // lo = 1 ms, R = 50 ms: 1 + 49 * 20 / 50 = 20.6 ms (989 samples). Before the fix: 10.6 ms (508).
    const want = ((1 + (49 * 20) / 50) * FS) / 1000;
    expect(Math.abs(echo - want)).toBeLessThanOrEqual(2);
  });

  it('Compressor Release (up to 2000 ms, over the tap block’s 680 ms top): the shape matches the tap block', () => {
    const g = chainOf('dyn.compressor', { release: tapBinding(10, 2000) });
    const { ir } = lower(g, BLOCKS);
    const tap = ir.instances.find((i) => i.nodeId === `b#release`)!;
    const owner = ir.instances.find((i) => i.nodeId === 'b')!;
    // control.tap: "Tap tempo: period / N samples", out = period / N (0..1).
    const n = Number(/period \/ (\d+) samples/.exec(JSON.stringify(tap.code))![1]);
    // The owner's shape: Release = tap out * k * 2000 ms (Release reaches codegen as ms / 2000).
    const i0 = owner.code.findIndex((l) => 'comment' in l && /Release: shape/.test(l.comment ?? ''));
    const shape = owner.code.slice(i0 + 1, i0 + 4).filter((l) => 'op' in l) as Array<{
      op: string;
      args: Array<{ imm?: number }>;
    }>;
    let k = 1;
    for (const l of shape) {
      if (l.op === 'multri') k *= l.args[1]!.imm!;
      if (l.op === 'sls') k *= 2 ** l.args[1]!.imm!;
    }
    // Taps P samples apart must give P samples of release: (P / n) * k * 2000 ms = P / FS s.
    const msPerSample = (k * 2000) / n;
    console.log(
      `dyn.compressor Release on tap: tap divides by ${n} samples, ${msPerSample.toFixed(5)} ms per sample`,
    );
    // lo = 10 ms, R = 680 ms: (680 - 10) / 680 ms of Release per ms of tap. Before the fix: (2000 - 10) / 680.
    expect(msPerSample).toBeCloseTo(((680 - 10) / 680) * (1000 / FS), 5);
  });
});
