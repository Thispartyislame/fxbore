/**
 * ADR-028: the footswitch (ENABLE, SWITCH bit 15 ENABLEDB, DS_V1 p.18) bypasses in the program. Every Output fades
 * between the effect and the chip input of the same channel (IN0 left, IN1 right) over 5 ms (10-90 %).
 * Real lower -> compile -> assemble -> emulator (harness.ts).
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { BYPASS_EASE_SYM, BYPASS_FADE_MS, BYPASS_SYM, lower } from '../../src/index.ts';
import { c, chain, db, FS, patch, rms, run, sine } from './harness.ts';

const SETTLE = Math.round(FS * 0.05); // 50 ms: ten fade times
const N = SETTLE + 4800;
const left = sine(220, 0.5);
const right = sine(331, 0.4);

/** Both channels through a block of `type` (one per channel). */
function stereo(type: string, params: Record<string, ParamBinding>) {
  return patch(
    [
      ['in', 'io.input'],
      ['bl', type, params],
      ['br', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'bl.in'],
      ['in.r', 'br.in'],
      ['bl.out', 'out.l'],
      ['br.out', 'out.r'],
    ],
  );
}

/** Largest |a - b| over the settled part, in dB relative to full scale. */
const diffDb = (a: number[], b: (i: number) => number): number => {
  let m = 0;
  for (let i = SETTLE; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b(i)));
  return m === 0 ? -Infinity : db(m);
};

const secondDiff = (xs: number[], from: number, to: number): number => {
  let m = 0;
  for (let i = Math.max(2, from); i < to; i++)
    m = Math.max(m, Math.abs(xs[i]! - 2 * xs[i - 1]! + xs[i - 2]!));
  return m;
};

/** Samples from 10 % to 90 % of the way from `a` to `b`, starting the search at `from`. */
function riseSamples(xs: number[], from: number, a: number, b: number): number {
  const at = (f: number) => {
    const level = a + f * (b - a);
    for (let i = from; i < xs.length; i++) if ((b - a) * (xs[i]! - level) >= 0) return i;
    return Infinity;
  };
  return at(0.9) - at(0.1);
}

describe('footswitch bypass (ADR-028)', () => {
  it('lowering adds the bypass registers, preset on (0 = not bypassed), and reads SWITCH once', () => {
    const g = stereo('util.gain', { amount: c(-6) });
    const { ir } = lower(g, BLOCKS);
    expect(ir.presets.filter((p) => p.sym.startsWith('#bypass'))).toEqual([
      { sym: BYPASS_EASE_SYM, value: 0, format: 'S.31' },
      { sym: BYPASS_SYM, value: 0, format: 'S.31' },
    ]);
    const ops = ir.instances.flatMap((i) => i.code.filter((l) => 'op' in l));
    const reads = ops.filter((l) => 'op' in l && l.args.some((a) => 'phys' in a && a.phys === 'SWITCH'));
    expect(reads).toHaveLength(1);
  });

  it('on: a Gain -6 dB patch stays -6 dB, left and right', () => {
    const g = stereo('util.gain', { amount: c(-6) });
    const { l, r } = run(g, { n: N, left, right });
    const inL = Array.from({ length: N }, (_, i) => left(i)).slice(SETTLE);
    const inR = Array.from({ length: N }, (_, i) => right(i)).slice(SETTLE);
    expect(Math.abs(db(rms(l.slice(SETTLE)) / rms(inL)) + 6)).toBeLessThan(0.01);
    expect(Math.abs(db(rms(r.slice(SETTLE)) / rms(inR)) + 6)).toBeLessThan(0.01);
  });

  it('on: the output is bit for bit what the effect wrote (the bypass register sits at exactly 0)', () => {
    // A Gain of exactly 0 dB folds to a straight copy, so the output must be the input, quantized, sample for sample.
    const g = stereo('util.gain', { amount: c(0) });
    const { l } = run(g, { n: 2000, left });
    for (let i = 0; i < 2000; i++) expect(Math.abs(l[i]! - left(i))).toBeLessThan(2 ** -23);
  });

  it.each([
    ['Gain -6 dB', 'util.gain', { amount: c(-6) }],
    ['tremolo (smooth, 100 %)', 'mod.tremolo', { depth: c(100), rate: c(5) }],
    ['tremolo (square, 100 %)', 'mod.tremolo', { depth: c(100), rate: c(5), shape: c('square') }],
  ] as const)('off: %s gives the input back on each channel (below -100 dB)', (_, type, params) => {
    const g = stereo(type, params as Record<string, ParamBinding>);
    const { l, r } = run(g, { n: N, left, right, controls: [{ at: 0, set: { enabled: false } }] });
    const dl = diffDb(l, left);
    const dr = diffDb(r, right);
    console.log(`bypass off, ${type}: left - IN0 ${dl.toFixed(1)} dB, right - IN1 ${dr.toFixed(1)} dB`);
    expect(dl).toBeLessThan(-100);
    expect(dr).toBeLessThan(-100);
  });

  it('off: left is IN0 and right is IN1, even when the patch swaps them or has no Input block', () => {
    const swapped = patch(
      [
        ['in', 'io.input'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'out.r'],
        ['in.r', 'out.l'],
      ],
    );
    const on = run(swapped, { n: N, left, right });
    expect(diffDb(on.l, right)).toBeLessThan(-100); // on: swapped
    const off = run(swapped, { n: N, left, right, controls: [{ at: 0, set: { enabled: false } }] });
    expect(diffDb(off.l, left)).toBeLessThan(-100);
    expect(diffDb(off.r, right)).toBeLessThan(-100);

    const silent = patch([['out', 'io.output']], []);
    const s = run(silent, { n: N, left, right, controls: [{ at: 0, set: { enabled: false } }] });
    expect(diffDb(s.l, left)).toBeLessThan(-100);
    expect(diffDb(s.r, right)).toBeLessThan(-100);
  });

  it(`switching fades over about ${BYPASS_FADE_MS} ms (10-90 %), both ways`, () => {
    const g = chain('util.gain', { amount: c(-6) });
    const dc = () => 0.5;
    const offAt = 2400;
    const onAt = 7200;
    const { l } = run(g, {
      n: 12000,
      left: dc,
      controls: [
        { at: offAt, set: { enabled: false } },
        { at: onAt, set: { enabled: true } },
      ],
    });
    const wet = l[offAt - 1]!;
    const dry = l[onAt - 1]!;
    expect(Math.abs(db(wet / 0.5) + 6)).toBeLessThan(0.01);
    expect(Math.abs(dry - 0.5)).toBeLessThan(1e-6);
    const down = riseSamples(l, offAt, wet, dry);
    const up = riseSamples(l, onAt, dry, wet);
    console.log(
      `bypass fade 10-90 %: off ${((down / FS) * 1000).toFixed(2)} ms, on ${((up / FS) * 1000).toFixed(2)} ms`,
    );
    for (const n of [down, up]) expect(Math.abs((n / FS) * 1000 - BYPASS_FADE_MS)).toBeLessThan(0.1);
    expect(l[11999]).toBe(wet); // back on: exactly the effect again
  });

  it('switching mid-note does not click (second difference within about 2x the clean note)', () => {
    // A held note through Gain -6 dB, switched off and back on at points away from its zero crossings. The largest
    // second difference (x[n] - 2 x[n-1] + x[n-2]) of the output around each switch is compared with the note's own.
    // A cut within one sample would be a jump of up to 0.25 here, thousands of times the note's own.
    const rows: string[] = [];
    for (const hz of [82.4, 220, 440]) {
      const note = sine(hz, 0.5);
      const g = chain('util.gain', { amount: c(-6) });
      const offAt = 4800 + 137;
      const onAt = 14400 + 59;
      const { l } = run(g, {
        n: 24000,
        left: note,
        controls: [
          { at: offAt, set: { enabled: false } },
          { at: onAt, set: { enabled: true } },
        ],
      });
      const clean = secondDiff(
        Array.from({ length: 4800 }, (_, i) => note(i)),
        0,
        4800,
      );
      const around = (at: number) => secondDiff(l, at - 480, at + 960);
      const ratio = Math.max(around(offAt), around(onAt)) / clean;
      rows.push(`${hz} Hz ${ratio.toFixed(2)}x`);
      expect(ratio, `${hz} Hz`).toBeLessThan(2.2);
    }
    console.log(`bypass switch: largest second difference against the clean note's: ${rows.join(', ')}`);
  });

  it('a program loaded while the pedal is off starts off: no burst of the effect (ADR-030)', () => {
    // The sim reloads the program after every edit. Before ADR-030 the ease started at "on" and faded to the clean
    // input over ~5 ms: Gain +12 dB on a -12 dBFS note burst to -0.1 dBFS for the first 3 ms.
    const g = chain('util.gain', { amount: c(12) });
    const note = sine(220, 0.25);
    const { l } = run(g, { n: 960, left: note, controls: [{ at: 0, set: { enabled: false } }] });
    let worst = 0;
    for (let i = 0; i < 960; i++) worst = Math.max(worst, Math.abs(l[i]! - note(i)));
    console.log(`reload while off: largest difference from the clean input ${db(worst).toFixed(1)} dB`);
    expect(db(worst)).toBeLessThan(-100);
    // ... and one loaded while on starts on, with the effect bit for bit from the first sample.
    const on = run(chain('util.gain', { amount: c(0) }), { n: 960, left: note });
    for (let i = 0; i < 960; i++) expect(Math.abs(on.l[i]! - note(i))).toBeLessThan(2 ** -23);
  });
});
