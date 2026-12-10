/**
 * "Every sound setting can follow a pot or a switch" (BINDABILITY.md in @fxstudio/blocks): chorus, vibrato and
 * flanger depth, and the phaser's stage count. Numbers at a few pot positions, a switch test per block, and the
 * bound setting compared with the same setting fixed. Real lower -> compile -> assemble -> emulator.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { c, FS, run, sine } from './harness.ts';
import { atPot, chainOf, maxAbsDiff, onPot, onSwitch, pots, switches } from './bindable-harness.ts';

const log = (s: string) => console.log(s);
const N = 9600;
const input = sine(440, 0.3);

/** Output of `type` with the given params and controls. */
const out = (type: string, params: Record<string, ParamBinding>, controls = pots()) =>
  run(chainOf(type, params), { n: N, left: input, controls }).l;

/**
 * The CHR depth (in samples) a bound run used: the fixed depth (whole samples near `expect`) whose output is
 * bit-identical, or undefined if none is.
 */
function matchDepth(
  type: string,
  others: Record<string, ParamBinding>,
  bound: number[],
  expect: number,
): number | undefined {
  for (const d of [Math.round(expect), Math.round(expect) - 1, Math.round(expect) + 1]) {
    if (d < 1) continue;
    const fixed = out(type, { ...others, depth: c((d * 1000) / FS) });
    if (maxAbsDiff(bound, fixed) === 0) return d;
  }
  return undefined;
}

const DEPTH_BLOCKS: Array<[string, number, number, Record<string, ParamBinding>]> = [
  ['mod.chorus', 1, 20, { rate: c(2), mix: c(50) }],
  ['mod.vibrato', 0.1, 5, { rate: c(5) }],
  ['mod.flanger', 0.5, 8, { rate: c(1), feedback: c(60), mix: c(50) }],
];

describe.each(DEPTH_BLOCKS)('%s: Depth on a pot or a switch', (type, min, max, others) => {
  it('the pot sets the sweep depth in whole samples, the same sound as the depth fixed there', () => {
    const found = [0, 0.3, 0.5, 1].map((p) => {
      const ms = atPot(min, max, p);
      const bound = out(type, { ...others, depth: onPot(0, min, max) }, pots(p));
      const d = matchDepth(type, others, bound, (ms * FS) / 1000);
      return { p, ms, model: (ms * FS) / 1000, d };
    });
    log(
      `${type} depth pot ${found.map((f) => `${f.p}: ${f.d} samples (model ${f.model.toFixed(2)})`).join(', ')}`,
    );
    for (const f of found) {
      expect(f.d, `pot ${f.p}`).toBeDefined();
      expect(Math.abs(f.d! - f.model), `pot ${f.p}`).toBeLessThanOrEqual(0.51); // rounded to the nearest sample, as a fixed depth is
    }
    expect(found[0]!.d!).toBeLessThan(found[1]!.d!);
    expect(found[1]!.d!).toBeLessThan(found[3]!.d!);
  });
  it('a switch picks the two depths exactly (off = min, on = max)', () => {
    for (const on of [false, true]) {
      const ms = on ? max : min;
      const bound = out(type, { ...others, depth: onSwitch(0, min, max) }, switches(on));
      const fixed = out(type, { ...others, depth: c(ms) });
      log(
        `${type} depth switch ${on ? 'on' : 'off'} vs fixed ${ms} ms: max diff ${maxAbsDiff(bound, fixed)}`,
      );
      expect(maxAbsDiff(bound, fixed)).toBe(0);
    }
  });
});

describe('mod.phaser: Stages on a pot or a switch', () => {
  const others = { rate: c(0.5), depth: c(80), feedback: c(50), mix: c(50) };
  it('a pot in thirds gives 2, 4 and 6 stages, exactly as the fixed counts', () => {
    const stages = ['2', '4', '6'];
    [0.1, 0.5, 0.9].forEach((p, i) => {
      const bound = out('mod.phaser', { ...others, stages: onPot(0, 0, 2) }, pots(p));
      const fixed = out('mod.phaser', { ...others, stages: c(stages[i]!) });
      expect(maxAbsDiff(bound, fixed), `pot ${p} -> ${stages[i]} stages`).toBe(0);
    });
    // The three really differ.
    const two = out('mod.phaser', { ...others, stages: c('2') });
    const six = out('mod.phaser', { ...others, stages: c('6') });
    log(`mod.phaser 2 vs 6 stages: max diff ${maxAbsDiff(two, six).toFixed(3)}`);
    expect(maxAbsDiff(two, six)).toBeGreaterThan(0.05);
  });
  it('a switch toggles between two chosen counts (off = 2, on = 6)', () => {
    for (const [on, n] of [
      [false, '2'],
      [true, '6'],
    ] as const) {
      const bound = out('mod.phaser', { ...others, stages: onSwitch(0, 0, 2) }, switches(on));
      const fixed = out('mod.phaser', { ...others, stages: c(n) });
      // ADR-030: a choice on a switch passes through a fade gain of full scale (1 - 2^-31), a few 1e-8 off.
      expect(maxAbsDiff(bound, fixed), `${n} stages`).toBeLessThan(1e-7);
    }
  });
});
