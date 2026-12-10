/**
 * "Every sound setting can follow a pot or a switch" (BINDABILITY.md in @fxstudio/blocks): filter cutoffs,
 * resonance and filter types. Numbers at a few pot positions, a switch test per block, and the pot at position
 * p compared with the setting fixed at the value the pot gives there. Real lower -> compile -> assemble -> emulator.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding } from '@fxstudio/contracts';
import { c, db, FS, run, sine } from './harness.ts';
import {
  atPot,
  boundVsConst,
  chainOf,
  maxAbsDiff,
  onPot,
  onSwitch,
  pots,
  rmsOf,
  switches,
} from './bindable-harness.ts';

const log = (s: string) => console.log(s);

/** Steady-state gain in dB of a block at `hz` (sine amp 0.1), with the given controls. */
function gainAt(type: string, params: Record<string, ParamBinding>, hz: number, controls = pots()): number {
  const settle = Math.round(FS * 0.5);
  const len = Math.round(FS / hz) * Math.max(1, Math.round((0.1 * hz) / 1)) || 4800;
  const o = run(chainOf(type, params), { n: settle + len, left: sine(hz, 0.1), controls }).l;
  return db(rmsOf(o.slice(settle)) / (0.1 / Math.SQRT2));
}

describe('filter.dcblock: Cutoff on a pot or a switch', () => {
  it('the higher the cutoff, the more a 20 Hz rumble is removed (pot 0, 0.5, 1)', () => {
    const g = [0, 0.5, 1].map((p) => gainAt('filter.dcblock', { freq: onPot(0, 5, 80) }, 20, pots(p)));
    const model = [0, 0.5, 1].map((p) => {
      const fc = atPot(5, 80, p);
      return db(20 / Math.hypot(20, fc)); // one-pole high-pass
    });
    log(
      `filter.dcblock 20 Hz gain at pot 0/0.5/1: ${g.map((v) => v.toFixed(2)).join(' / ')} dB (model ${model.map((v) => v.toFixed(2)).join(' / ')})`,
    );
    g.forEach((v, i) => expect(v).toBeCloseTo(model[i]!, 0));
    expect(g[0]!).toBeGreaterThan(g[1]!);
    expect(g[1]!).toBeGreaterThan(g[2]!);
  });
  it('the pot at 0.3 sounds like the cutoff fixed there; a switch picks 5 or 80 Hz', () => {
    const r = boundVsConst('filter.dcblock', 'freq', 5, 80, 0.3, {}, { n: 9600, left: sine(30, 0.3) });
    // The fixed cutoff is an S.15 step (0.25 Hz at 48 kHz); the pot path is finer, so they differ slightly.
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(2e-3);
    const sw = (on: boolean) => gainAt('filter.dcblock', { freq: onSwitch(0, 5, 80) }, 20, switches(on));
    const fixed = (hz: number) => gainAt('filter.dcblock', { freq: c(hz) }, 20);
    log(`filter.dcblock switch off/on: ${sw(false).toFixed(2)} / ${sw(true).toFixed(2)} dB at 20 Hz`);
    expect(sw(false)).toBeCloseTo(fixed(5), 1);
    expect(sw(true)).toBeCloseTo(fixed(80), 1);
  });
});

describe('filter.tilt: Pivot on a pot or a switch', () => {
  const others = { tilt: c(100) };
  it('with the highs tilted up, a 1 kHz tone gets louder as the pivot moves down (pot 1, 0.5, 0)', () => {
    const g = [1, 0.5, 0].map((p) =>
      gainAt('filter.tilt', { ...others, freq: onPot(0, 100, 4000) }, 1000, pots(p)),
    );
    log(`filter.tilt 1 kHz gain, pivot pot 1/0.5/0: ${g.map((v) => v.toFixed(2)).join(' / ')} dB`);
    expect(g[0]!).toBeLessThan(g[1]!);
    expect(g[1]!).toBeLessThan(g[2]!);
  });
  it('the pot at 0.4 sounds like the pivot fixed there; a switch picks the two ends', () => {
    const r = boundVsConst('filter.tilt', 'freq', 100, 4000, 0.4, others, { n: 4800, left: sine(700, 0.3) });
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(2e-3);
    for (const [on, hz] of [
      [false, 100],
      [true, 4000],
    ] as const) {
      const a = gainAt('filter.tilt', { ...others, freq: onSwitch(0, 100, 4000) }, 1000, switches(on));
      expect(a, `switch ${on}`).toBeCloseTo(gainAt('filter.tilt', { ...others, freq: c(hz) }, 1000), 1);
    }
  });
});

describe('filter.shelf: Corner and Mode on a pot or a switch', () => {
  it('a -12 dB low shelf cuts a 500 Hz tone more as the corner rises (pot 0, 0.05, 1)', () => {
    const g = [0, 0.05, 1].map((p) =>
      gainAt('filter.shelf', { mode: c('low'), gain: c(-12), freq: onPot(0, 30, 10000) }, 500, pots(p)),
    );
    log(`filter.shelf 500 Hz gain, corner pot 0/0.05/1: ${g.map((v) => v.toFixed(2)).join(' / ')} dB`);
    expect(g[0]!).toBeGreaterThan(-0.5);
    expect(g[0]!).toBeGreaterThan(g[1]!);
    expect(g[1]!).toBeGreaterThan(g[2]!);
    expect(g[2]!).toBeLessThan(-11);
  });
  it('the pot at 0.2 sounds like the corner fixed there (at 48 and 32 kHz)', () => {
    const r = boundVsConst(
      'filter.shelf',
      'freq',
      30,
      10000,
      0.2,
      { gain: c(-12) },
      { n: 4800, left: sine(1500, 0.3) },
    );
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(3e-3);
  });
  it('Mode on a switch: off = low shelf (cuts 100 Hz), on = high shelf (cuts 8 kHz); a pot picks by halves', () => {
    const p = { freq: c(1000), gain: c(-12) };
    const at = (mode: ParamBinding, controls: ReturnType<typeof pots>) => [
      gainAt('filter.shelf', { ...p, mode }, 100, controls),
      gainAt('filter.shelf', { ...p, mode }, 8000, controls),
    ];
    const off = at(onSwitch(0, 0, 1), switches(false));
    const on = at(onSwitch(0, 0, 1), switches(true));
    const potLow = at(onPot(0, 0, 1), pots(0.2));
    const potHigh = at(onPot(0, 0, 1), pots(0.8));
    log(
      `filter.shelf mode switch off: ${off.map((v) => v.toFixed(2)).join(' / ')} dB at 100 Hz / 8 kHz; on: ${on.map((v) => v.toFixed(2)).join(' / ')}`,
    );
    expect(off[0]!).toBeLessThan(-10);
    expect(off[1]!).toBeGreaterThan(-1);
    expect(on[0]!).toBeGreaterThan(-1);
    expect(on[1]!).toBeLessThan(-10);
    // ADR-030: the switch passes through a fade gain of full scale (1 - 2^-31); the pot does not.
    potLow.forEach((v, i) => expect(v).toBeCloseTo(off[i]!, 5));
    potHigh.forEach((v, i) => expect(v).toBeCloseTo(on[i]!, 5));
    const fixedHigh = at(c('high'), pots());
    on.forEach((v, i) => expect(v).toBeCloseTo(fixedHigh[i]!, 6));
  });
});

describe('filter.shelf: Boost / Cut on a switch or a pot, both ways', () => {
  it('a switch gives a -12 dB cut (off) or a +9 dB boost (on), as the fixed settings; the pot is even in dB', () => {
    const at = (gain: ParamBinding, controls = pots()) =>
      gainAt('filter.shelf', { mode: c('low'), freq: c(300), gain }, 40, controls);
    const sw = [false, true].map((on) => at(onSwitch(0, -12, 9), switches(on)));
    const fixed = [at(c(-12)), at(c(9))];
    const pot = [0, 0.5, 1].map((p) => at(onPot(0, -15, 12), pots(p)));
    log(
      `filter.shelf 40 Hz gain: switch off/on ${sw.map((v) => v.toFixed(2)).join(' / ')} dB (fixed ${fixed.map((v) => v.toFixed(2)).join(' / ')}); pot 0/0.5/1 ${pot.map((v) => v.toFixed(2)).join(' / ')} dB`,
    );
    sw.forEach((v, i) => expect(v).toBeCloseTo(fixed[i]!, 1));
    expect(pot[2]! - pot[0]!).toBeGreaterThan(25);
  });
});

describe('filter.onepole: Mode on a pot or a switch, with hysteresis', () => {
  const p = { freq: c(1000) };
  it('switch off = low-pass, on = high-pass; same sound as the fixed modes', () => {
    for (const [on, mode] of [
      [false, 'lowpass'],
      [true, 'highpass'],
    ] as const) {
      const a = run(chainOf('filter.onepole', { ...p, mode: onSwitch(0, 0, 1) }), {
        n: 4800,
        left: sine(300, 0.3),
        controls: switches(on),
      }).l;
      const b = run(chainOf('filter.onepole', { ...p, mode: c(mode) }), { n: 4800, left: sine(300, 0.3) }).l;
      // ADR-030: a choice on a switch passes through a fade gain of full scale (1 - 2^-31), a few 1e-8 off.
      expect(maxAbsDiff(a, b), mode).toBeLessThan(1e-7);
    }
  });
  it('a pot resting near the middle does not flicker between the two types', () => {
    // Pot path: 0.3 (low-pass) -> 0.505 (just past the middle: stays low-pass) -> 0.52 (high-pass)
    // -> 0.495 (stays high-pass) -> 0.48 (low-pass). Each step lasts 2400 samples; a 10 kHz tone tells them apart.
    const path = [0.3, 0.505, 0.52, 0.495, 0.48];
    const controls = path.map((v, i) => ({
      at: i * 2400,
      set: { pots: [v, 0, 0, 0, 0, 0] as ControlState['pots'] },
    }));
    const o = run(chainOf('filter.onepole', { ...p, mode: onPot(0, 0, 1) }), {
      n: path.length * 2400,
      left: sine(10000, 0.3),
      controls,
    }).l;
    const lv = path.map((_, i) => db(rmsOf(o.slice(i * 2400 + 1200, (i + 1) * 2400)) / (0.3 / Math.SQRT2)));
    log(
      `filter.onepole 10 kHz level along the pot path ${path.join(' -> ')}: ${lv.map((v) => v.toFixed(1)).join(' / ')} dB`,
    );
    const isHigh = lv.map((v) => v > -3);
    expect(isHigh).toEqual([false, false, true, true, false]);
  });
});

describe('filter.svf: Resonance and Mode on a pot or a switch', () => {
  it('Resonance on a pot: the peak at the cutoff grows with Q (pot 0, 0.5, 1 = Q 0.5, 5.25, 10)', () => {
    const g = [0, 0.5, 1].map((p) =>
      gainAt('filter.svf', { mode: c('lowpass'), freq: c(1000), q: onPot(0, 0.5, 10) }, 1000, pots(p)),
    );
    const want = [0, 0.5, 1].map((p) => db(atPot(0.5, 10, p)));
    log(
      `filter.svf gain at the cutoff, Q pot 0/0.5/1: ${g.map((v) => v.toFixed(2)).join(' / ')} dB (20 log Q: ${want.map((v) => v.toFixed(2)).join(' / ')})`,
    );
    g.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 0));
  });
  it('the Q pot at 0.3 sounds like Q fixed there', () => {
    const r = boundVsConst(
      'filter.svf',
      'q',
      0.5,
      10,
      0.3,
      { freq: c(800) },
      { n: 4800, left: sine(700, 0.05) },
    );
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(2e-3);
  });
  it('Mode on a pot: four quarters give low-pass, band-pass, high-pass and notch, exactly as the fixed modes', () => {
    const modes = ['lowpass', 'bandpass', 'highpass', 'notch'];
    [0.1, 0.35, 0.6, 0.9].forEach((pos, i) => {
      const a = run(chainOf('filter.svf', { freq: c(1000), q: c(2), mode: onPot(0, 0, 3) }), {
        n: 2400,
        left: sine(700, 0.2),
        controls: pots(pos),
      }).l;
      const b = run(chainOf('filter.svf', { freq: c(1000), q: c(2), mode: c(modes[i]!) }), {
        n: 2400,
        left: sine(700, 0.2),
      }).l;
      expect(maxAbsDiff(a, b), `pot ${pos} -> ${modes[i]}`).toBe(0);
    });
  });
  it('Mode on a switch toggles between two chosen types (off = band-pass, on = notch)', () => {
    for (const [on, mode] of [
      [false, 'bandpass'],
      [true, 'notch'],
    ] as const) {
      const a = run(chainOf('filter.svf', { freq: c(1000), mode: onSwitch(0, 1, 3) }), {
        n: 2400,
        left: sine(1000, 0.2),
        controls: switches(on),
      }).l;
      const b = run(chainOf('filter.svf', { freq: c(1000), mode: c(mode) }), {
        n: 2400,
        left: sine(1000, 0.2),
      }).l;
      // ADR-030: a choice on a switch passes through a fade gain of full scale (1 - 2^-31), a few 1e-8 off.
      expect(maxAbsDiff(a, b), mode).toBeLessThan(1e-7);
    }
  });
});
