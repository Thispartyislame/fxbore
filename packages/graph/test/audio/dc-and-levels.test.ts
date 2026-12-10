/**
 * ADR-030, the smaller fixes from the 2026-12-10 bug hunt, measured on the real lower -> compile -> assemble ->
 * emulator path (harness.ts):
 * - feedback loops round their delay writes toward zero, so tails die out to exactly 0 (no DC, no limit cycles);
 * - dyn.metal has a DC blocker after its clippers;
 * - filter.onepole is bilinear (-3 dB at Cutoff, low-pass and high-pass);
 * - dyn.drive / dyn.asym: a quiet note comes out at Drive + Level;
 * - filter.tilt balances at its Pivot;
 * - time.multitap plays its echoes at half level, so the defaults don't clip a plucked note.
 * Delay-memory write rounding on the chip is UNVERIFIED (STATUS question for Steve); these numbers are the emulator's.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { c, chain, db, FS, gainDb, rms, run, sine } from './harness.ts';

/** A 220 Hz note at 0.5 for 1 s, then silence. */
const noteThenSilence = (i: number) => (i < FS ? sine(220, 0.5)(i) : 0);

/** Plucked saw: 14 harmonics, peak about 0.33, decaying with tau = 1 s. */
const pluck =
  (hz: number) =>
  (i: number): number => {
    let s = 0;
    for (let h = 1; h <= 14; h++) s += Math.sin((2 * Math.PI * hz * h * i) / FS) / h;
    return ((0.3 * s * Math.exp(-i / FS) * 2) / Math.PI) as number;
  };

describe('feedback tails die out to exactly 0 (ADR-030)', () => {
  // Before (same note): reverb Decay 100 held -49.7 dBFS (mean -3.1e-3) for ever, Decay 0 -74 dBFS; comb 95%
  // -67.8 dBFS; flanger 95% -76 dBFS; multitap 80 / 100 settled at -72 dBFS, all DC.
  it.each([
    ['time.reverb Decay 100', 'time.reverb', { decay: c(100), mix: c(100) }, 10],
    ['time.reverb Decay 0', 'time.reverb', { decay: c(0), mix: c(100) }, 5],
    ['time.comb +95%', 'time.comb', { feedback: c(95) }, 5],
    ['time.comb -95%', 'time.comb', { feedback: c(-95) }, 5],
    ['mod.flanger 95%', 'mod.flanger', { feedback: c(95) }, 5],
    ['time.multitap Repeats 80, Fade 100', 'time.multitap', { feedback: c(80), fade: c(100) }, 19],
  ] as Array<[string, string, Record<string, ParamBinding>, number]>)(
    '%s: silent %i s after the note',
    (_, type, params, secs) => {
      const n = FS * (secs + 0.5);
      const { l } = run(chain(type, params), { n, left: noteThenSilence });
      const tail = l.slice(FS * secs);
      expect(tail.reduce((m, x) => Math.max(m, Math.abs(x)), 0)).toBe(0);
    },
    60_000,
  );
});

describe('dyn.metal has no DC offset (ADR-030)', () => {
  // Before: a static offset of -0.153 (defaults), -0.43 (Low 100%), -0.077 (Low 0%), on a plucked low E.
  it.each([
    ['defaults', {}],
    ['Low 100%', { low: c(100) }],
  ] as Array<[string, Record<string, ParamBinding>]>)('%s: the average is 0 after 0.2 s', (_, params) => {
    const hz = 82.41;
    const { l } = run(chain('dyn.metal', params), { n: FS * 2, left: pluck(hz) });
    const per = Math.round((4 * FS) / hz);
    let worst = 0;
    for (let s = Math.round(FS * 0.2); s + per < l.length; s += per >> 2) {
      const m = l.slice(s, s + per).reduce((a, b) => a + b, 0) / per;
      worst = Math.max(worst, Math.abs(m));
    }
    console.log(`dyn.metal ${_}: largest 4-period average after 0.2 s ${worst.toExponential(2)}`);
    expect(worst).toBeLessThan(0.005);
  });
  it('silence in, silence out', () => {
    const { l } = run(chain('dyn.metal'), { n: FS });
    expect(Math.max(...l.slice(FS / 2).map(Math.abs))).toBeLessThan(1e-3);
  });
});

describe('filter.onepole high-pass is -3 dB at Cutoff (ADR-030)', () => {
  // Before: high-pass -3.58 / -4.17 / -6.01 / -9.36 / -13.16 / -17.56 dB at 1 / 2 / 5 / 10 / 15 / 20 kHz. The
  // low-pass is unchanged (-3.00 at 1 kHz, -2.86 at 5 kHz, drifting to -1.2 dB at 20 kHz).
  it.each([
    ['highpass', 1000],
    ['highpass', 2000],
    ['highpass', 5000],
    ['highpass', 10000],
    ['highpass', 15000],
    ['highpass', 20000],
  ] as const)('%s at %i Hz', (mode, hz) => {
    expect(
      Math.abs(gainDb(chain('filter.onepole', { mode: c(mode), freq: c(hz) }), hz, 0.1) + 3.01),
    ).toBeLessThan(0.05);
  });
});

describe('Drive + Level is what a quiet note gets (ADR-030)', () => {
  // Before (Drive 0, Level -6): dyn.drive -2.48 dB, dyn.asym -3.05 dB.
  it.each(['dyn.drive', 'dyn.asym', 'dyn.hardclip'])('%s, Drive 0 dB, Level -6 dB: -6 dB', (type) => {
    expect(Math.abs(gainDb(chain(type, { drive: c(0), level: c(-6) }), 220, 0.01) + 6)).toBeLessThan(0.05);
  });
  it('dyn.asym, Drive 12 dB, Bias 40%, Level -12 dB: 0 dB on a quiet note', () => {
    expect(
      Math.abs(gainDb(chain('dyn.asym', { drive: c(12), bias: c(40), level: c(-12) }), 220, 0.002)),
    ).toBeLessThan(0.1);
  });
  it('dyn.asym, Bias on a pot at 40%: within 0.2 dB of the fixed bias', () => {
    const pot: ParamBinding = {
      kind: 'pot',
      index: 0,
      min: 0,
      max: 50,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    };
    const g = chain('dyn.asym', { drive: c(12), bias: pot, level: c(-12) });
    const n = 9600;
    const amp = 0.002;
    const { l } = run(g, {
      n,
      left: sine(220, amp),
      controls: [{ at: 0, set: { pots: [0.8, 0, 0, 0, 0, 0] as never } }],
    });
    const got = db(rms(l.slice(4800)) / (amp / Math.SQRT2));
    console.log(`dyn.asym bias on a pot (40%): quiet-note gain ${got.toFixed(2)} dB (target 0)`);
    expect(Math.abs(got)).toBeLessThan(0.2);
  });
});

describe('filter.tilt balances at its Pivot (ADR-030)', () => {
  // Before: +100% at 800 Hz was +2.95 dB at the Pivot, -100% +3.35 dB, +100% at 4 kHz +1.72 dB.
  it.each([
    [100, 800],
    [-100, 800],
    [50, 800],
    [100, 4000],
    [-100, 200],
  ])('Tilt %i%%, Pivot %i Hz: 0 dB at the Pivot, +-6 dB far from it', (tilt, pivot) => {
    const g = chain('filter.tilt', { tilt: c(tilt), freq: c(pivot) });
    expect(Math.abs(gainDb(g, pivot))).toBeLessThan(0.5);
    const far = 6.02 * (tilt / 100);
    expect(Math.abs(gainDb(g, 15000) - far)).toBeLessThan(0.6);
    expect(Math.abs(gainDb(g, pivot / 64) + far)).toBeLessThan(0.6);
  });
});

describe('time.multitap defaults do not clip a plucked note (ADR-030)', () => {
  // Before: a plucked 110 Hz saw (peak 0.33) came out at 0.65; with a louder pluck (0.52) it hit full scale.
  it.each([82.41, 110, 330])('%f Hz: the echoes peak no higher than the note', (hz) => {
    const { l } = run(chain('time.multitap'), { n: FS * 3, left: pluck(hz) });
    let inPeak = 0;
    for (let i = 0; i < FS; i++) inPeak = Math.max(inPeak, Math.abs(pluck(hz)(i)));
    const outPeak = l.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    console.log(`multitap pluck ${hz} Hz: in ${inPeak.toFixed(3)}, echoes ${outPeak.toFixed(3)}`);
    expect(outPeak).toBeLessThanOrEqual(inPeak);
  });
});
