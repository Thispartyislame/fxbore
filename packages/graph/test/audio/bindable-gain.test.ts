/**
 * util.gain's Amount on a control covers the whole -60..+12 dB (Steve: "Let Gain boost on a pot too"). A
 * controlled Amount is a dB level (dB / 60) turned into a gain with EXP2 and a saturating SLS 2 (codegen.ts,
 * IS p.21, p.16), as Drive, Makeup and Shelf do. Measured through the real lower -> compile -> assemble -> run
 * path; the emulator follows IS v1.2 (LOG2/EXP2 rounding and hardware parity UNVERIFIED).
 */
import { describe, expect, it } from 'vitest';
import { c, db, FS, patch, rms, run, sine } from './harness.ts';
import { chainOf, onPot, onSwitch, peakOf, potReading, pots, switches } from './bindable-harness.ts';

/** 1 kHz at -20 dBFS (peak 0.1), the test signal for every level below. */
const AMP = 0.1;
const SETTLE = 9600; // 200 ms: the chip's pot smoothing (the Pot block's default) settles well inside this
const LEN = 4800; // 100 ms = 100 whole periods of 1 kHz
const POSITIONS = [0, 0.25, 0.5, 0.75, 1];
/** dB a linear -60..+12 pot gives at position p (12-bit reading, DS_V1 p.21-22). */
const expected = (p: number) => -60 + 72 * potReading(p);

const levelDb = (out: number[]) => db(rms(out.slice(SETTLE)) / (AMP / Math.SQRT2));

describe('util.gain Amount on a control: -60..+12 dB', () => {
  it('Amount on Pot 1 (sugar, linear -60..+12): output level at pot 0, 1/4, 1/2, 3/4, 1', () => {
    const g = chainOf('util.gain', { amount: onPot(0, -60, 12) });
    const rows = POSITIONS.map((p) => {
      const got = levelDb(run(g, { n: SETTLE + LEN, left: sine(1000, AMP), controls: pots(p) }).l);
      return { p, expected: expected(p), got };
    });
    console.log(
      'Gain on Pot 1, 1 kHz at -20 dBFS:',
      rows.map((r) => `${r.p}: ${r.got.toFixed(3)} dB (want ${r.expected.toFixed(3)})`).join('; '),
    );
    // EXP2_GUARD costs 0.006 dB; at -60 dB the 1 kHz output is a few S.31 steps of the signal, still exact here.
    for (const r of rows) expect(Math.abs(r.got - r.expected), `pot ${r.p}`).toBeLessThan(0.02);
  });

  it('a Pot block wired into Amount maps its 0..1 output across -60..+12', () => {
    const g = patch(
      [
        ['in', 'io.input'],
        ['pot', 'control.pot', { index: c(1) }],
        ['b', 'util.gain'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['pot.out', 'b.amount'],
        ['b.out', 'out.l'],
      ],
    );
    const amount = g.nodes.find((n) => n.id === 'b')!.params.amount;
    expect(amount).toMatchObject({ kind: 'wire', min: -60, max: 12, curve: 'linear' });
    const rows = POSITIONS.map((p) => {
      const got = levelDb(run(g, { n: SETTLE + LEN, left: sine(1000, AMP), controls: pots(p) }).l);
      return { p, expected: expected(p), got };
    });
    console.log(
      'Gain from a Pot block, 1 kHz at -20 dBFS:',
      rows.map((r) => `${r.p}: ${r.got.toFixed(3)} dB (want ${r.expected.toFixed(3)})`).join('; '),
    );
    // The Pot block reads the chip's smoothed pot (POT0_SMTH), which settles to the same 12-bit value.
    for (const r of rows) expect(Math.abs(r.got - r.expected), `pot ${r.p}`).toBeLessThan(0.05);
  });

  it('a switch binding: off -12 dB, on +6 dB, the same level as each fixed value', () => {
    const g = chainOf('util.gain', { amount: onSwitch(0, -12, 6) });
    const res = ([false, true] as const).map((on) => {
      const got = levelDb(run(g, { n: SETTLE + LEN, left: sine(1000, AMP), controls: switches(on) }).l);
      const fixed = levelDb(
        run(chainOf('util.gain', { amount: c(on ? 6 : -12) }), { n: SETTLE + LEN, left: sine(1000, AMP) }).l,
      );
      return { on, got, fixed };
    });
    console.log(
      'Gain on Switch 1:',
      res
        .map((r) => `${r.on ? 'on' : 'off'}: ${r.got.toFixed(3)} dB (fixed ${r.fixed.toFixed(3)})`)
        .join('; '),
    );
    expect(res[0]!.got).toBeCloseTo(-12, 1);
    expect(res[1]!.got).toBeCloseTo(6, 1);
    for (const r of res) expect(Math.abs(r.got - r.fixed)).toBeLessThan(0.02);
  });

  it('+12 dB on a pot clips a loud wave flat (saturates at full scale, never wraps)', () => {
    const g = chainOf('util.gain', { amount: onPot(0, -60, 12) });
    // Full scale (the largest positive S.31 value and -1.0) and the clipping lesson's -6 dBFS wave.
    for (const amp of [1, 0.5]) {
      const x = (i: number) =>
        Math.max(-1, Math.min(1 - 2 ** -31, amp * Math.sin((2 * Math.PI * 220 * i) / FS)));
      const out = run(g, { n: SETTLE + LEN, left: x, controls: pots(1) }).l;
      const tail = out.slice(SETTLE);
      const sign = tail.every((v, i) => {
        const xi = x(SETTLE + i);
        return xi === 0 || v === 0 || Math.sign(v) === Math.sign(xi);
      });
      const flat = tail.filter((v) => Math.abs(v) >= 1 - 2 ** -20).length / tail.length;
      // Harmonics: everything but the 220 Hz fundamental, as a share of the output's power.
      const n = tail.length;
      let re = 0,
        im = 0;
      tail.forEach((v, i) => {
        const w = (2 * Math.PI * 220 * (SETTLE + i)) / FS;
        re += v * Math.cos(w);
        im += v * Math.sin(w);
      });
      const fundRms = (2 * Math.hypot(re, im)) / n / Math.SQRT2;
      const thd = Math.sqrt(Math.max(0, rms(tail) ** 2 - fundRms ** 2)) / fundRms;
      console.log(
        `+12 dB on a pot, 220 Hz at ${amp === 1 ? 'full scale' : '-6 dBFS'}: peak ${peakOf(tail).toFixed(6)}, ` +
          `min ${Math.min(...tail).toFixed(6)}, flat-topped ${(flat * 100).toFixed(1)}% of samples, THD ${(thd * 100).toFixed(1)}%, ` +
          `sign kept: ${sign}`,
      );
      expect(sign).toBe(true); // no wrap-around: a wrapped sample would flip sign
      expect(peakOf(tail)).toBeGreaterThan(0.99);
      expect(peakOf(tail)).toBeLessThanOrEqual(1);
      expect(Math.min(...tail)).toBeGreaterThanOrEqual(-1);
      expect(thd).toBeGreaterThan(0.1); // the u1-l3 lesson's "chopped flat" check
    }
  });

  it('0 dB sits at 5/6 of the travel of a -60..+12 pot (EXP2_GUARD costs 0.006 dB)', () => {
    // 0 dB sits at 60/72 of a linear -60..+12 pot: 5/6 of the travel.
    const p = 5 / 6;
    const got = levelDb(
      run(chainOf('util.gain', { amount: onPot(0, -60, 12) }), {
        n: SETTLE + LEN,
        left: sine(1000, AMP),
        controls: pots(p),
      }).l,
    );
    console.log(`Gain on Pot 1 at 5/6 of the travel (${expected(p).toFixed(3)} dB): ${got.toFixed(3)} dB`);
    expect(Math.abs(got - expected(p))).toBeLessThan(0.02);
  });
});
