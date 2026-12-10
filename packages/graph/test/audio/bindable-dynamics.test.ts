/**
 * "Every sound setting can follow a pot" (BINDABILITY.md in @fxstudio/blocks): drive, bias, envelope times and
 * gain, gate release. Each test checks the pot changes the sound in the intended direction, with numbers at a few
 * pot positions, and that the pot at position p sounds like the setting fixed at the value the pot gives there.
 * Real lower -> compile -> assemble -> emulator; LOG2/EXP2 rounding on the chip is UNVERIFIED (STATUS question 3).
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import type { PatchGraph } from '@fxstudio/contracts';
import { c, db, FS, patch, run, sine, type RunOpts } from './harness.ts';
import {
  atPot,
  boundVsConst,
  chainOf,
  dbr,
  maxAbsDiff,
  onPot,
  onSwitch,
  peakOf,
  pots,
  rmsOf,
  switches,
} from './bindable-harness.ts';

/** Magnitude of the `hz` component of xs (single-bin DFT over whole periods). */
function tone(xs: number[], hz: number): number {
  let re = 0;
  let im = 0;
  xs.forEach((x, i) => {
    re += x * Math.cos((2 * Math.PI * hz * i) / FS);
    im += x * Math.sin((2 * Math.PI * hz * i) / FS);
  });
  return (2 * Math.hypot(re, im)) / xs.length;
}

/** Small-signal gain in dB of `g` at 1 kHz with Pot 1 at p. */
function smallGainDb(type: string, params: Record<string, ParamBinding>, p: number, amp = 0.001): number {
  const n = 4800;
  const o = run(chainOf(type, params), { n: n + 4800, left: sine(1000, amp), controls: pots(p) }).l;
  return db(rmsOf(o.slice(4800)) / (amp / Math.SQRT2));
}

const log = (s: string) => console.log(s);

describe.each([
  // type, max drive dB, other params, small-signal factor after the drive (level only: ADR-030 divides the soft
  // clip's slope out of the drive, so a quiet note gets exactly Drive plus Level)
  ['dyn.drive', 36, { level: c(-6) }, dbr(-6)],
  ['dyn.hardclip', 40, { level: c(-9) }, dbr(-9)],
  ['dyn.asym', 30, { level: c(-6), bias: c(25) }, dbr(-6)],
] as const)('%s: Drive on a pot', (type, max, others, k) => {
  it(`small sounds are raised by the drive: 0, ${max / 2} and ${max} dB at pot 0, 0.5 and 1`, () => {
    for (const p of [0, 0.5, 1]) {
      const want = atPot(0, max, p) + db(k);
      const got = smallGainDb(type, { ...others, drive: onPot(0, 0, max) }, p);
      log(`${type} drive pot ${p}: ${got.toFixed(2)} dB (model ${want.toFixed(2)})`);
      expect(got, `pot ${p}`).toBeCloseTo(want, 1);
    }
  });
  it('a loud sound on the pot clips like the same drive set as a number', () => {
    const r = boundVsConst(type, 'drive', 0, max, 0.6, others, { n: 2400, left: sine(300, 0.3) });
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(2e-3);
    expect(peakOf(r.bound)).toBeGreaterThan(0.2);
  });
});

describe('dyn.asym: Bias on a pot', () => {
  it('more bias, more of the octave-up (second harmonic) tone: pot 0 none, pot 0.5 and 1 rising', () => {
    const others = { drive: c(12), level: c(-6) };
    const n = 9600;
    const h2: number[] = [];
    for (const p of [0, 0.5, 1]) {
      const o = run(chainOf('dyn.asym', { ...others, bias: onPot(0, 0, 50) }), {
        n: n + 4800,
        left: sine(500, 0.3),
        controls: pots(p),
      }).l.slice(4800);
      const rel = db(tone(o, 1000) / tone(o, 500));
      log(`dyn.asym bias pot ${p} (${atPot(0, 50, p).toFixed(1)}%): 2nd harmonic ${rel.toFixed(1)} dB`);
      h2.push(rel);
    }
    expect(h2[0]!).toBeLessThan(-80);
    expect(h2[1]!).toBeGreaterThan(-40);
    expect(h2[2]!).toBeGreaterThan(h2[1]!);
  });
  it('the pot at 0.4 sounds like Bias fixed at the same value', () => {
    const r = boundVsConst(
      'dyn.asym',
      'bias',
      0,
      50,
      0.4,
      { drive: c(12), level: c(-6) },
      {
        n: 4800,
        left: sine(500, 0.3),
      },
    );
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(1e-3);
  });
});

describe('dyn.envelope: every setting on a pot', () => {
  /** Envelope of In.l, read through a Mixer whose Wet is a steady 0.999 on In.r: Out.l = 0.999 x envelope. */
  const envPatch = (params: Record<string, ParamBinding>): PatchGraph =>
    patch(
      [
        ['in', 'io.input'],
        ['b', 'dyn.envelope', params],
        ['m', 'util.mixer'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['in.r', 'm.wet'],
        ['b.out', 'm.mix'],
        ['m.out', 'out.l'],
      ],
    );
  const runEnv = (params: Record<string, ParamBinding>, o: RunOpts) =>
    run(envPatch(params), { ...o, right: () => 0.999 }).l;
  const vsConst = (param: string, min: number, max: number, p: number, o: RunOpts) => {
    const value = atPot(min, max, p);
    return {
      bound: runEnv({ ...others, [param]: onPot(0, min, max) }, { ...o, controls: pots(p) }),
      fixed: runEnv({ ...others, [param]: c(value) }, o),
      value,
    };
  };
  /** A 500 Hz burst at 0.4 from 0.05 s to 0.25 s, silence around it. */
  const burst = (i: number) =>
    i < 0.05 * FS || i > 0.25 * FS ? 0 : 0.4 * Math.sin((2 * Math.PI * 500 * i) / FS);
  const n = Math.round(0.6 * FS);
  const others = { attack: c(5), release: c(150), gain: c(6) };

  it('Gain on a pot (0 to 30 dB): the control signal grows by 0, 15 and 30 dB', () => {
    const lv: number[] = [];
    for (const p of [0, 0.5, 1]) {
      const o = runEnv(
        { ...others, gain: onPot(0, 0, 30) },
        {
          n: 9600,
          left: sine(500, 0.02),
          controls: pots(p),
        },
      );
      lv.push(db(rmsOf(o.slice(4800))));
    }
    log(
      `dyn.envelope gain pot 0/0.5/1: ${lv.map((v) => (v - lv[0]!).toFixed(2)).join(' / ')} dB above pot 0`,
    );
    expect(lv[1]! - lv[0]!).toBeCloseTo(atPot(0, 30, 0.5), 1);
    expect(lv[2]! - lv[0]!).toBeCloseTo(atPot(0, 30, 1), 1);
  });

  it.each([
    ['attack', 0.5, 200],
    ['release', 10, 3000],
  ] as const)('%s on a pot follows the fixed setting at pot 0.1 and 0.5', (param, min, max) => {
    for (const p of [0.1, 0.5]) {
      const r = vsConst(param, min, max, p, { n, left: burst });
      expect(maxAbsDiff(r.bound, r.fixed), `pot ${p}, ${r.value.toFixed(1)} ms`).toBeLessThan(2e-3);
    }
  });

  it('a faster Attack rises sooner; a longer Release falls later (numbers at three pot positions)', () => {
    const level = (param: 'attack' | 'release', p: number, t: number) => {
      const max = param === 'attack' ? 200 : 3000;
      const min = param === 'attack' ? 0.5 : 10;
      const o = runEnv(
        { ...others, [param]: onPot(0, min, max) },
        {
          n,
          left: burst,
          controls: pots(p),
        },
      );
      return o[Math.round(t * FS)]!;
    };
    const att = [0, 0.25, 1].map((p) => level('attack', p, 0.06)); // 10 ms into the burst
    const rel = [0, 0.05, 1].map((p) => level('release', p, 0.35)); // 100 ms after it
    log(`dyn.envelope 10 ms into a burst, attack pot 0/0.25/1: ${att.map((v) => v.toFixed(3)).join(' / ')}`);
    log(`dyn.envelope 100 ms after it, release pot 0/0.05/1: ${rel.map((v) => v.toFixed(3)).join(' / ')}`);
    expect(att[0]!).toBeGreaterThan(att[1]!);
    expect(att[1]!).toBeGreaterThan(att[2]!);
    expect(rel[0]!).toBeLessThan(rel[1]!);
    expect(rel[1]!).toBeLessThan(rel[2]!);
  });
});

describe('dyn.gate: Release on a pot', () => {
  /** -20 dB for 0.2 s (gate open), then -70 dB (below the -50 dB threshold): the gate closes over the release. */
  const x = (i: number) => (i < 0.2 * FS ? 0.1 : 0.000316) * Math.sin((2 * Math.PI * 400 * i) / FS);
  const n = Math.round(0.5 * FS);
  const others = { threshold: c(-50) };

  it('a longer release keeps the gate open longer after the sound falls below the threshold', () => {
    const left: number[] = [];
    for (const p of [0, 0.05, 1]) {
      const o = run(chainOf('dyn.gate', { ...others, release: onPot(0, 5, 2000) }), {
        n,
        left: x,
        controls: pots(p),
      }).l;
      // Gain 100 ms after the drop: output level / input level.
      const i0 = Math.round(0.3 * FS);
      const g = rmsOf(o.slice(i0, i0 + 120)) / (0.000316 / Math.SQRT2);
      log(
        `dyn.gate release pot ${p} (${atPot(5, 2000, p).toFixed(0)} ms): gain ${db(g).toFixed(1)} dB 100 ms after`,
      );
      left.push(g);
    }
    expect(left[0]!).toBeLessThan(dbr(-60));
    expect(left[1]!).toBeGreaterThan(left[0]!);
    expect(left[2]!).toBeGreaterThan(left[1]!);
    expect(db(left[2]!)).toBeGreaterThan(-1);
  });

  it('the pot at 0.1 closes like Release fixed at the same value', () => {
    const r = boundVsConst('dyn.gate', 'release', 5, 2000, 0.1, others, { n, left: x });
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(2e-5);
  });
});

describe('dynamics on a switch: two values, the same sound as each fixed value', () => {
  it.each([
    ['dyn.compressor', 'ratio', 1, 20, { threshold: c(-20), makeup: c(6) }],
    ['dyn.compressor', 'attack', 0.5, 100, { threshold: c(-30) }],
    ['dyn.drive', 'drive', 0, 36, { level: c(-12) }],
    ['dyn.asym', 'bias', 0, 50, {}],
    ['dyn.gate', 'release', 5, 2000, { threshold: c(-30) }],
    ['dyn.chainsaw', 'drive', 10, 90, {}],
    ['dyn.chainsaw', 'mid', -100, 100, {}],
    ['dyn.metal', 'drive', 10, 90, {}],
    ['dyn.metal', 'freq', 300, 2000, { mid: c(-80) }],
  ] as const)('%s %s: switch off = %d, on = %d', (type, param, off, on, others) => {
    const x = (i: number) => (i < 2400 ? 0.4 : 0.004) * Math.sin((2 * Math.PI * 440 * i) / FS);
    for (const [pressed, value] of [
      [false, off],
      [true, on],
    ] as const) {
      const a = run(chainOf(type, { ...others, [param]: onSwitch(0, off, on) }), {
        n: 4800,
        left: x,
        controls: switches(pressed),
      }).l;
      const b = run(chainOf(type, { ...others, [param]: c(value) }), { n: 4800, left: x }).l;
      // A switch gives the pot path's exact end values; only the runtime mapping's rounding differs.
      expect(maxAbsDiff(a, b), `switch ${pressed}`).toBeLessThan(3e-3);
    }
  });
});
