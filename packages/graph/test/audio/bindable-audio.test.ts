/**
 * Audio assertions for settings that became bindable ("every sound setting can follow a pot", BINDABILITY.md in
 * @fxstudio/blocks). Each test puts the setting on a pot and checks, at a few pot positions, that the sound
 * changes in the intended direction and by the amount the docs promise, against float models re-derived from
 * the documented equations (never the blocks' own code). Real lower -> compile -> assemble -> emulator.
 * LOG2/EXP2 rounding on the chip is UNVERIFIED (STATUS question 3); these numbers are the emulator's.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { c, db, FS, last, patch, run, type RunOpts } from './harness.ts';

const dbr = (d: number) => 10 ** (d / 20);
/** The chip reads a pot as 12 bits (DS_V1 p.20): position p reads round(p * 4095) / 4096. */
const potReading = (p: number) => Math.round(p * 4095) / 4096;
const maxAbsDiff = (a: number[], b: number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

/** Pot `index` (0-based) as a sugar binding over min..max, linear, no smoothing. */
export const onPot = (index: number, min: number, max: number): ParamBinding => ({
  kind: 'pot',
  index: index as 0,
  min,
  max,
  curve: 'linear',
  smoothingMs: 0,
  invert: false,
});

/** Engineering value a linear pot binding gives at position p. */
export const atPot = (min: number, max: number, p: number) => min + (max - min) * potReading(p);

/** In.l -> block -> Out.l. */
function chainOf(type: string, params: Record<string, ParamBinding>): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['b.out', 'out.l'],
    ],
  );
}

/** Pots 1..6 at the given positions from sample 0. */
export const pots = (...ps: number[]): RunOpts['controls'] => {
  const all = [0, 0, 0, 0, 0, 0].map((v, i) => ps[i] ?? v) as ControlState['pots'];
  return [{ at: 0, set: { pots: all } }];
};

describe('dyn.compressor: every setting on a pot', () => {
  interface Comp {
    thr: number;
    ratio: number;
    attack: number;
    release: number;
    makeup: number;
  }
  /**
   * Documented model: env follows |x| with steps k = 1 - e^(-1/N) (attack when rising, release when falling);
   * gain = 2^(-(1 - 1/R) max(log2(env + 2^-15) - log2 T, 0) - 2^-10) x makeup.
   */
  function model(xs: number[], p: Comp): number[] {
    const kA = 1 - Math.exp(-1 / ((p.attack / 1000) * FS));
    const kR = 1 - Math.exp(-1 / ((p.release / 1000) * FS));
    const lt = Math.log2(dbr(p.thr));
    let env = 0;
    return xs.map((x) => {
      const d = Math.abs(x) - env;
      env += (d < 0 ? kR : kA) * d;
      const over = Math.max(Math.log2(env + 2 ** -15) - lt, 0);
      return Math.max(-1, Math.min(1, x * 2 ** (-(1 - 1 / p.ratio) * over - 2 ** -10) * dbr(p.makeup)));
    });
  }
  const P: Comp = { thr: -20, ratio: 4, attack: 5, release: 150, makeup: 0 };
  const consts = (p: Comp): Record<string, ParamBinding> => ({
    threshold: c(p.thr),
    ratio: c(p.ratio),
    attack: c(p.attack),
    release: c(p.release),
    makeup: c(p.makeup),
  });

  it('Ratio on Pot 1 (1 to 20): a -6 dB sound comes out at -6, -18.7 and -19.3 dB at pot 0, 0.5 and 1', () => {
    const g = chainOf('dyn.compressor', { ...consts(P), ratio: onPot(0, 1, 20) });
    const a = dbr(-6);
    const outs: number[] = [];
    for (const p of [0, 0.5, 1]) {
      const R = atPot(1, 20, p);
      const out = db(last(run(g, { n: 9600, left: () => a, controls: pots(p) }).l));
      // Static curve: -20 + 14 / R dB; -0.006 dB from the EXP2 guard.
      expect(out, `pot ${p}, ratio ${R.toFixed(2)}`).toBeCloseTo(-20 + 14 / R - 0.006, 1);
      outs.push(out);
      console.log(`compressor ratio pot ${p} (${R.toFixed(2)}:1): ${out.toFixed(2)} dB out`);
    }
    expect(outs[0]!).toBeGreaterThan(outs[1]!);
    expect(outs[1]!).toBeGreaterThan(outs[2]!);
  });

  it('Makeup on Pot 2 (0 to 24 dB): a quiet sound below the Threshold is raised by 0, 12 and 24 dB', () => {
    const g = chainOf('dyn.compressor', { ...consts(P), makeup: onPot(1, 0, 24) });
    const a = dbr(-40);
    for (const p of [0, 0.5, 1]) {
      const want = atPot(0, 24, p);
      const out = db(last(run(g, { n: 4800, left: () => a, controls: pots(0, p) }).l));
      expect(out - -40, `pot ${p}`).toBeCloseTo(want - 0.006, 1);
      console.log(`compressor makeup pot ${p} (${want.toFixed(2)} dB): +${(out + 40).toFixed(3)} dB`);
    }
  });

  /** A loud 500 Hz burst from 0.1 s to 0.4 s, quiet before and after. */
  const burst = (i: number) =>
    (i < 0.1 * FS || i > 0.4 * FS ? 0.05 : 0.5) * Math.sin((2 * Math.PI * 500 * i) / FS);
  const n = Math.round(0.7 * FS);
  const xs = Array.from({ length: n }, (_, i) => burst(i));
  /** Output level `ms` into the burst, in dB below the input (how much the attack has already squeezed). */
  const squeezeAt = (o: number[], ms: number) => {
    const i0 = Math.round(0.1 * FS + (ms * FS) / 1000);
    const seg = o.slice(i0, i0 + 48);
    const ref = xs.slice(i0, i0 + 48);
    return db(Math.sqrt(seg.reduce((s, v) => s + v * v, 0) / ref.reduce((s, v) => s + v * v, 0)));
  };

  it('Attack on Pot 3 (0.5 to 100 ms): the faster the attack, the more the start of a loud note is squeezed', () => {
    const g = chainOf('dyn.compressor', { ...consts(P), attack: onPot(2, 0.5, 100) });
    const squeeze: number[] = [];
    for (const p of [0, 0.25, 1]) {
      const ms = atPot(0.5, 100, p);
      const o = run(g, { n, left: burst, controls: pots(0, 0, p) }).l;
      expect(maxAbsDiff(o, model(xs, { ...P, attack: ms })), `pot ${p}, ${ms.toFixed(1)} ms`).toBeLessThan(
        2e-3,
      );
      squeeze.push(squeezeAt(o, 10));
      console.log(
        `compressor attack pot ${p} (${ms.toFixed(1)} ms): ${squeeze[squeeze.length - 1]!.toFixed(2)} dB at 10 ms`,
      );
    }
    // 0.5 ms has grabbed the note 10 ms in; 100 ms has barely started.
    expect(squeeze[0]!).toBeLessThan(-8);
    expect(squeeze[0]!).toBeLessThan(squeeze[1]!);
    expect(squeeze[1]!).toBeLessThan(squeeze[2]!);
    expect(squeeze[2]!).toBeGreaterThan(-2);
  });

  it('Release on Pot 4 (10 to 2000 ms): the longer the release, the longer the quiet part stays squeezed', () => {
    const g = chainOf('dyn.compressor', { ...consts(P), release: onPot(3, 10, 2000) });
    const after: number[] = [];
    for (const p of [0, 0.1, 1]) {
      const ms = atPot(10, 2000, p);
      const o = run(g, { n, left: burst, controls: pots(0, 0, 0, p) }).l;
      expect(maxAbsDiff(o, model(xs, { ...P, release: ms })), `pot ${p}, ${ms.toFixed(0)} ms`).toBeLessThan(
        2e-3,
      );
      // Gain 100 ms after the burst ends.
      const i0 = Math.round(0.5 * FS);
      after.push(db(Math.abs(o.slice(i0, i0 + 96).reduce((m, v) => Math.max(m, Math.abs(v)), 0)) / 0.05));
      console.log(
        `compressor release pot ${p} (${ms.toFixed(0)} ms): ${after[after.length - 1]!.toFixed(2)} dB 100 ms after`,
      );
    }
    expect(after[0]!).toBeGreaterThan(-0.5); // 10 ms: long recovered
    expect(after[0]!).toBeGreaterThan(after[1]!);
    expect(after[1]!).toBeGreaterThan(after[2]!);
    expect(after[2]!).toBeLessThan(-8); // 2 s: still squeezed
  });

  it('all five settings on Pots 1-5 at once follow the same model', () => {
    const g = chainOf('dyn.compressor', {
      threshold: onPot(0, -50, 0),
      ratio: onPot(1, 1, 20),
      attack: onPot(2, 0.5, 100),
      release: onPot(3, 10, 2000),
      makeup: onPot(4, 0, 24),
    });
    const ps = [0.6, 0.3, 0.1, 0.05, 0.25];
    // Threshold is a ratio-dB param: the pot moves the ratio 10^(dB/20) linearly between the two ends.
    const thrRatio = dbr(-50) + (1 - dbr(-50)) * potReading(ps[0]!);
    const p: Comp = {
      thr: 20 * Math.log10(thrRatio),
      ratio: atPot(1, 20, ps[1]!),
      attack: atPot(0.5, 100, ps[2]!),
      release: atPot(10, 2000, ps[3]!),
      makeup: atPot(0, 24, ps[4]!),
    };
    const o = run(g, { n, left: burst, controls: pots(...ps) }).l;
    expect(maxAbsDiff(o, model(xs, p))).toBeLessThan(4e-3);
  });

  it('a constant Release next to a controlled Attack (the MREG path) still follows the model', () => {
    const g = chainOf('dyn.compressor', { ...consts({ ...P, release: 300 }), attack: onPot(0, 0.5, 100) });
    const o = run(g, { n, left: burst, controls: pots(0.2) }).l;
    expect(maxAbsDiff(o, model(xs, { ...P, release: 300, attack: atPot(0.5, 100, 0.2) }))).toBeLessThan(2e-3);
  });
});
