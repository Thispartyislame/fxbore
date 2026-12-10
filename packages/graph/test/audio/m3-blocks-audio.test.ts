/**
 * Audio assertions (brief §5 gate 5) for the M3 blocks: shelf and tilt EQ, hard clip, asymmetric drive, noise
 * gate, compressor, multi-tap and ping-pong echo, comb, all-pass, small reverb, pan & phase. Real lower ->
 * compile -> assemble -> emulator. Expected numbers come from the equations written in each block's docs and
 * codegen comments, re-derived here in floating point (transfer functions, difference equations, float models
 * of the documented signal flow); they never call the blocks' own code.
 *
 * Two chip facts the models use:
 * - S.15 immediates (MULTRI, ADDSI) are what the official assembler makes of a fraction v:
 *   truncate(v * (2^31 - 1)) shifted right 16 bits (A1, checked against the official listings), see q15().
 * - Delay memory keeps the 16 MSBs of what WRDEL writes (IS v1.2 p.27, p.50), see mem().
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import {
  atRate,
  c,
  chain,
  db,
  FS,
  gainDb,
  last,
  patch,
  rms,
  run,
  sine,
  type NodeSpec,
  type RunOpts,
} from './harness.ts';

const q15 = (v: number): number => Math.floor(Math.trunc(v * (2 ** 31 - 1)) / 65536) / 32768;
const mem = (v: number): number => Math.floor(clamp1(v) * 32768) / 32768;
const clamp1 = (v: number): number => Math.min(1, Math.max(-1, v));
const max = (xs: number[]) => xs.reduce((a, b) => Math.max(a, b), -Infinity);
const maxAbsDiff = (a: number[], b: number[]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
/** The chip reads a knob as 12 bits (DS_V1 p.21): position p reads round(p * 4095) / 4096. */
const potReading = (p: number) => Math.round(p * 4095) / 4096;
const dbr = (d: number) => 10 ** (d / 20);

type C = [number, number];
const cadd = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const cscale = (a: C, k: number): C => [a[0] * k, a[1] * k];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const cabs = (a: C) => Math.hypot(a[0], a[1]);
const zPow = (hz: number, n: number, fs = FS): C => [
  Math.cos((2 * Math.PI * hz * n) / fs),
  -Math.sin((2 * Math.PI * hz * n) / fs),
];

function lpH(f: number, hz: number, fs = FS): C {
  const k = q15(1 - Math.exp((-2 * Math.PI * f) / fs));
  return cdiv([k, 0], cadd([1, 0], cscale(zPow(hz, 1, fs), -(1 - k))));
}

/** Bilinear one-pole low-pass with step G (ADR-030): G (1 + z^-1) / (1 - (1 - 2G) z^-1). */
function blG(f: number, fs = FS): number {
  const g = Math.tan((Math.PI * f) / fs);
  return g / (1 + g);
}
function blH(G: number, hz: number, fs = FS): C {
  const z1 = zPow(hz, 1, fs);
  return cdiv(cscale(cadd([1, 0], z1), G), cadd([1, 0], cscale(z1, -(1 - 2 * G))));
}

/** A patch whose block is driven from a knob: knob 1 (no smoothing) wired into `param`. */
function knobbed(type: string, param: string, params: Record<string, ParamBinding> = {}): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['k', 'control.pot', { smooth: c(false) }],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['k.out', `b.${param}`],
      ['b.out', 'out.l'],
    ],
  );
}
const knobAt = (p: number): RunOpts['controls'] => [
  { at: 0, set: { pots: [p, 0, 0, 0, 0, 0] as ControlState['pots'] } },
];

/** Gain in dB at `hz` with the knob at `p`. */
function knobGainDb(g: PatchGraph, p: number, hz: number, amp = 0.1): number {
  const settle = 4800;
  const period = FS / hz;
  const len = Math.round(period * Math.max(1, Math.round(4800 / period)));
  const o = run(g, { n: settle + len, left: sine(hz, amp), controls: knobAt(p) });
  const ref = Array.from({ length: len }, (_, i) => sine(hz, amp)(settle + i));
  return db(rms(o.l.slice(settle)) / rms(ref));
}

/** Amplitude of the `hz` component of xs (single-bin DFT over whole periods). */
function toneAmp(xs: number[], hz: number): number {
  let re = 0;
  let im = 0;
  xs.forEach((v, i) => {
    re += v * Math.cos((2 * Math.PI * hz * i) / FS);
    im -= v * Math.sin((2 * Math.PI * hz * i) / FS);
  });
  return (2 * Math.hypot(re, im)) / xs.length;
}

const impulse =
  (at = 0, amp = 0.5) =>
  (i: number) =>
    i === at ? amp : 0;

describe('filter.shelf', () => {
  /**
   * Documented: low y = x + (G - 1) lp; high y = x + (G - 1) hp; boosts computed at 1/4 scale, times 4.
   * lp is the bilinear one-pole with its pole at the Corner: lp = b lp' + (1 - b)(x + x')/2,
   * k = 1 - b = 2K / (1 + K), K = tan(pi f / fs), f at most 0.45 fs; k from 0.99 up is applied as 1 + (k - 1).
   */
  function shelfLpH(f: number, hz: number, fs = FS): C {
    const K = Math.tan((Math.PI * Math.min(f, 0.45 * fs)) / fs);
    const kExact = (2 * K) / (1 + K);
    const k = kExact < 0.99 ? q15(kExact) : 1 + q15(kExact - 1);
    const z1 = zPow(hz, 1, fs);
    return cdiv(cscale(cadd([1, 0], z1), k / 2), cadd([1, 0], cscale(z1, -(1 - k))));
  }
  function shelfDb(mode: 'low' | 'high', G: number, f: number, hz: number, fs = FS): number {
    const L = shelfLpH(f, hz, fs);
    const H = cadd([1, 0], cscale(L, -1));
    const band = mode === 'low' ? L : H;
    const rest = mode === 'low' ? H : L;
    if (G < 1) return db(cabs(cadd(rest, cscale(band, q15(G)))));
    return db(cabs(cscale(cadd([q15(0.25), 0], cscale(band, q15((G - 1) / 4))), 4)));
  }
  const shelf = (mode: string, freq: number, gain: number) =>
    chain('filter.shelf', { mode: c(mode), freq: c(freq), gain: c(gain) });

  /** Gain in dB for a steady input (0 Hz) and for +a, -a, +a, ... (half the sample rate), after settling. */
  function endsDb(g: PatchGraph, amp: number): { dc: number; top: number } {
    const n = Math.round(g.globals.sampleRate * 0.4);
    const dc = run(g, { n, left: () => amp }).l;
    const top = run(g, { n, left: (i) => (i % 2 ? -amp : amp) }).l;
    return { dc: db(Math.abs(last(dc)) / amp), top: db(Math.abs(last(top)) / amp) };
  }

  it('reaches exactly the set gain at its own end and 0 dB at the other (0 Hz and half the sample rate)', () => {
    let worst = 0;
    for (const fs of [48000, 32000, 24000])
      for (const freq of [30, 250, 3000, 10000])
        for (const gain of [-15, -6, 6, 12])
          for (const mode of ['low', 'high'] as const) {
            const { dc, top } = endsDb(atRate(shelf(mode, freq, gain), fs), gain > 0 ? 0.2 : 0.5);
            const [wantDc, wantTop] = mode === 'low' ? [gain, 0] : [0, gain];
            const err = Math.max(Math.abs(dc - wantDc), Math.abs(top - wantTop));
            expect(err, `${mode} ${freq} Hz ${gain} dB at ${fs}`).toBeLessThan(0.05);
            worst = Math.max(worst, err);
          }
    expect(worst).toBeGreaterThan(0); // measured, not skipped
  });

  it('low shelf +12 dB at 250 Hz follows the formula from the bass to the top', () => {
    const g = shelf('low', 250, 12);
    for (const hz of [30, 100, 250, 1000, 8000, 20000])
      expect(gainDb(g, hz, 0.1)).toBeCloseTo(shelfDb('low', dbr(12), 250, hz), 1);
    expect(gainDb(g, 30, 0.1)).toBeGreaterThan(11.9);
    expect(Math.abs(gainDb(g, 8000, 0.1))).toBeLessThan(0.1); // the first-order tail: +0.05 dB
  });

  it('high shelf -12 dB at 3 kHz: highs down to -12 dB, lows untouched', () => {
    const g = shelf('high', 3000, -12);
    for (const hz of [100, 1000, 3000, 12000, 20000])
      expect(gainDb(g, hz, 0.3)).toBeCloseTo(shelfDb('high', dbr(-12), 3000, hz), 1);
    expect(gainDb(g, 100, 0.3)).toBeGreaterThan(-0.01);
    expect(gainDb(g, 20000, 0.3)).toBeLessThan(-11.5);
  });

  it('high shelf boost and low shelf cut follow the formula too, also at 32 kHz with a corner above fs / 4', () => {
    for (const hz of [200, 2000, 10000])
      expect(gainDb(shelf('high', 2000, 9), hz, 0.1)).toBeCloseTo(shelfDb('high', dbr(9), 2000, hz), 1);
    for (const hz of [50, 300, 3000])
      expect(gainDb(shelf('low', 300, -9), hz, 0.3)).toBeCloseTo(shelfDb('low', dbr(-9), 300, hz), 1);
    // 10 kHz at 32 kHz: K = tan(pi * 10/32) > 1, so k > 1 takes the 1 + (k - 1) path.
    const hi = atRate(shelf('high', 10000, -9), 32000);
    for (const hz of [1000, 10000, 15000])
      expect(gainDb(hi, hz, 0.3)).toBeCloseTo(shelfDb('high', dbr(-9), 10000, hz, 32000), 1);
  });

  it('0 dB is an exact copy', () => {
    const o = run(shelf('low', 250, 0), { n: 300, left: sine(440, 0.7) });
    for (let i = 0; i < 300; i++) expect(o.l[i]).toBeCloseTo(Math.fround(sine(440, 0.7)(i)), 6);
  });

  it('Boost / Cut on a knob goes from a -15 dB cut (knob at 0) to a +12 dB boost (knob at full)', () => {
    const g = knobbed('filter.shelf', 'gain', { mode: c('low'), freq: c(250) });
    // A controlled Boost / Cut is a dB level made into a gain with EXP2 (bound.ts), so the knob reaches the
    // whole range, even steps in dB: -15 dB at 0, -1.5 dB in the middle, +12 dB at full (each -0.006 dB).
    expect(knobGainDb(g, 0, 40)).toBeCloseTo(shelfDb('low', dbr(-15), 250, 40), 1);
    expect(knobGainDb(g, 0.5, 40)).toBeCloseTo(shelfDb('low', dbr(-1.5), 250, 40), 1);
    expect(knobGainDb(g, 1, 40)).toBeCloseTo(shelfDb('low', dbr(12), 250, 40), 1);
    const { dc, top } = endsDb(g, 0.5); // knob at 0
    expect(dc).toBeCloseTo(-15, 1);
    expect(Math.abs(top)).toBeLessThan(0.05);
  });
});

describe('filter.tilt', () => {
  /**
   * Documented: y = 2^-t lp + 2^t hp, computed at half scale with S.15 gains for a constant tilt; the split is a
   * bilinear one-pole at Pivot x 2^t (exact G for a constant tilt, G(Pivot) x 2^t on a control; ADR-030).
   */
  function tiltDb(t: number, hz: number, f = 800, constant = true): number {
    const L = blH(constant ? q15(blG(f * 2 ** t)) : blG(f) * 2 ** t, hz);
    const H = cadd([1, 0], cscale(L, -1));
    // A controlled tilt goes through EXP2 with a guard of 2^-10 (both gains x 2^(-2^-10)).
    const gl = constant ? 2 * q15(2 ** -t / 2) : 2 ** (-t - 2 ** -10);
    const gh = constant ? 2 * q15(2 ** t / 2) : 2 ** (t - 2 ** -10);
    return db(cabs(cadd(cscale(L, gl), cscale(H, gh))));
  }

  it('+100%: lows about -6 dB, highs about +6 dB, 0 dB at the pivot, as the formula says', () => {
    const g = chain('filter.tilt', { tilt: c(100), freq: c(800) });
    for (const hz of [40, 400, 800, 2000, 15000]) expect(gainDb(g, hz, 0.2)).toBeCloseTo(tiltDb(1, hz), 1);
    expect(Math.abs(gainDb(g, 800, 0.2))).toBeLessThan(0.05);
    expect(gainDb(g, 40, 0.2)).toBeLessThan(-5.5);
    expect(gainDb(g, 15000, 0.2)).toBeGreaterThan(5.5);
  });

  it('-50% tilts the other way; 0% is flat', () => {
    const g = chain('filter.tilt', { tilt: c(-50), freq: c(800) });
    for (const hz of [40, 800, 15000]) expect(gainDb(g, hz, 0.3)).toBeCloseTo(tiltDb(-0.5, hz), 1);
    const flat = chain('filter.tilt', { tilt: c(0) });
    for (const hz of [40, 800, 15000]) expect(Math.abs(gainDb(flat, hz, 0.3))).toBeLessThan(0.01);
  });

  it('on a knob, the EXP2 path gives the same see-saw: knob at full = +100%, centre = flat', () => {
    const g = knobbed('filter.tilt', 'tilt', { freq: c(800) });
    const t = 2 * potReading(1) - 1;
    for (const hz of [40, 800, 15000]) expect(knobGainDb(g, 1, hz)).toBeCloseTo(tiltDb(t, hz, 800, false), 1);
    for (const hz of [40, 15000]) expect(Math.abs(knobGainDb(g, 0.5, hz))).toBeLessThan(0.05);
  });
});

/** emitScale as documented in shared/fx.ts: |f| < 1 one S.15 multiply; else f / 2^n then a saturating shift. */
function scaleBy(x: number, f: number): number {
  if (f === 1) return x;
  if (f < 1) return q15(f) * x;
  const n = Math.min(31, Math.max(1, Math.ceil(Math.log2(f) + 1e-12)));
  return clamp1(q15(f / 2 ** n) * x * 2 ** n);
}

describe('dyn.hardclip', () => {
  it('20 dB of drive, -6 dB level: y = level x clamp(10 x, -1, 1), flat tops at the level', () => {
    const n = 2400;
    const x = sine(200, 0.3);
    const o = run(chain('dyn.hardclip', { drive: c(20), level: c(-6) }), { n, left: x });
    const want = Array.from({ length: n }, (_, i) => q15(dbr(-6)) * scaleBy(x(i), 10));
    expect(maxAbsDiff(o.l, want)).toBeLessThan(1e-4);
    const flat = o.l.filter((v) => Math.abs(Math.abs(v) - q15(dbr(-6))) < 1e-4).length;
    expect(flat / n).toBeGreaterThan(0.5);
  });

  it('a quiet sound below the ceiling is only made louder, not changed in shape', () => {
    const o = run(chain('dyn.hardclip', { drive: c(12), level: c(0) }), { n: 500, left: sine(300, 0.05) });
    for (let i = 0; i < 500; i++) expect(o.l[i]).toBeCloseTo(scaleBy(sine(300, 0.05)(i), dbr(12)), 4);
  });
});

describe('dyn.asym', () => {
  /** Float model of the documented chain (codegen comment steps 1-6). */
  function model(xs: number[], driveDb: number, biasPct: number, levelDb: number): number[] {
    const b = biasPct / 100;
    const s = (u: number) => 1.5 * u - 0.5 * u ** 3;
    const k = q15(1 - Math.exp((-2 * Math.PI * 10) / FS));
    let avg = 0;
    return xs.map((x) => {
      let u = scaleBy(x, dbr(driveDb) / (1.5 * (1 - b * b))); // ADR-030: drive / the clip's slope at b
      if (b > 0) u = clamp1(u + q15(b));
      let v = u * (q15(0.75) - 0.25 * u * u);
      if (b > 0) v += q15(-s(b) / 2);
      avg += k * (v - avg);
      return scaleBy(v - avg, 2 * dbr(levelDb));
    });
  }

  it('matches the documented chain sample by sample (drive 12 dB, asymmetry 30%, level -6 dB)', () => {
    const n = 9600;
    const xs = Array.from({ length: n }, (_, i) => sine(220, 0.4)(i));
    const o = run(chain('dyn.asym', { drive: c(12), bias: c(30), level: c(-6) }), { n, left: (i) => xs[i]! });
    expect(maxAbsDiff(o.l, model(xs, 12, 30, -6))).toBeLessThan(1e-3);
  });

  it('asymmetry adds the octave (2nd harmonic); with none it stays out', () => {
    const n = 48000;
    const take = (bias: number) =>
      run(chain('dyn.asym', { drive: c(12), bias: c(bias), level: c(-6) }), {
        n,
        left: sine(200, 0.4),
      }).l.slice(24000);
    const asym = take(30);
    const sym = take(0);
    expect(db(toneAmp(asym, 400) / toneAmp(asym, 200))).toBeGreaterThan(-30);
    expect(db(toneAmp(sym, 400) / toneAmp(sym, 200))).toBeLessThan(-70);
  });

  it('silence stays silence (the bias is taken out again)', () => {
    const o = run(chain('dyn.asym', { drive: c(30), bias: c(50), level: c(0) }), { n: 4800 });
    expect(max(o.l.map(Math.abs))).toBeLessThan(1e-3);
  });
});

describe('dyn.gate', () => {
  /** Documented: env += k(|x| - env), k for 10 ms; open = env >= T; g = max(open, g r); y = x g. */
  function gainModel(xs: number[], thrDb: number, releaseMs: number): number[] {
    const k = q15(1 - Math.exp(-1 / (0.01 * FS)));
    const r = Math.exp(-1 / ((releaseMs / 1000) * FS));
    const T = dbr(thrDb);
    let env = 0;
    let g = 0;
    return xs.map((x) => {
      env += k * (Math.abs(x) - env);
      g = Math.max(env >= T ? 1 : 0, g * r);
      return g;
    });
  }
  const gate = (thr: number, rel: number) => chain('dyn.gate', { threshold: c(thr), release: c(rel) });

  it('a tone well above the Threshold passes unchanged; one well below is silenced', () => {
    const loud = run(gate(-40, 100), { n: 4800, left: sine(1000, 0.3) });
    for (let i = 100; i < 4800; i++) expect(loud.l[i]).toBeCloseTo(sine(1000, 0.3)(i), 4);
    const quiet = run(gate(-40, 100), { n: 4800, left: sine(1000, 0.003) });
    expect(rms(quiet.l)).toBeLessThan(1e-6);
  });

  it('after the sound drops below the Threshold, the volume falls as e^(-t / Release)', () => {
    const n = Math.round(0.6 * FS);
    const x = (i: number) => sine(1000, i < 0.2 * FS ? 0.3 : 0.02)(i);
    const xs = Array.from({ length: n }, (_, i) => x(i));
    const o = run(gate(-30, 100), { n, left: x });
    const want = gainModel(xs, -30, 100);
    for (let i = 0; i < n; i++) {
      if (Math.abs(xs[i]!) < 0.01) continue;
      expect(Math.abs((o.l[i] as number) / xs[i]! - want[i]!), `sample ${i}`).toBeLessThan(0.01);
    }
    // The model itself closes about 20-25 ms after the drop and is down to 1/e 100 ms later.
    const closed = want.findIndex((g, i) => i > 0.2 * FS && g < 1);
    expect(closed / FS - 0.2).toBeGreaterThan(0.015);
    expect(closed / FS - 0.2).toBeLessThan(0.03);
    expect(want[closed + 4800]).toBeCloseTo(Math.exp(-1), 2);
  });

  it('Threshold on a knob: knob at 0 (-80 dB) lets a quiet tone through, full (-10 dB) blocks a loud one', () => {
    const g = knobbed('dyn.gate', 'threshold', { release: c(50) });
    const quiet = run(g, { n: 4800, left: sine(1000, 0.003), controls: knobAt(0) });
    expect(rms(quiet.l.slice(2400))).toBeCloseTo(0.003 / Math.SQRT2, 4);
    const loud = run(g, { n: 4800, left: sine(1000, 0.3), controls: knobAt(1) });
    expect(rms(loud.l)).toBeLessThan(1e-6);
  });
});

describe('dyn.compressor', () => {
  interface Comp {
    thr: number;
    ratio: number;
    attack: number;
    release: number;
    makeup: number;
  }
  /** Documented: env follows |x| (attack/release steps); gain = 2^(-(1 - 1/R) max(log2(env + 2^-15) - log2 T, 0) - 2^-10). */
  function model(xs: number[], p: Comp): number[] {
    const kA = 1 - Math.exp(-1 / ((p.attack / 1000) * FS));
    const kR = 1 - Math.exp(-1 / ((p.release / 1000) * FS));
    const lt = Math.log2(dbr(p.thr));
    let env = 0;
    return xs.map((x) => {
      const d = Math.abs(x) - env;
      env += (d < 0 ? kR : kA) * d;
      const over = Math.max(Math.log2(env + 2 ** -15) - lt, 0);
      return scaleBy(x * 2 ** (-(1 - 1 / p.ratio) * over - 2 ** -10), dbr(p.makeup));
    });
  }
  const P: Comp = { thr: -20, ratio: 4, attack: 5, release: 150, makeup: 0 };
  const comp = (p: Comp) =>
    chain('dyn.compressor', {
      threshold: c(p.thr),
      ratio: c(p.ratio),
      attack: c(p.attack),
      release: c(p.release),
      makeup: c(p.makeup),
    });

  it('static curve: below the Threshold unchanged, above it 1 dB out for every 4 dB in (ratio 4)', () => {
    for (const inDb of [-40, -26, -20, -12, -6, -1]) {
      const a = dbr(inDb);
      const out = last(run(comp(P), { n: 9600, left: () => a }).l);
      const want = inDb <= -20 ? inDb : -20 + (inDb + 20) / 4;
      expect(db(out), `${inDb} dB in`).toBeCloseTo(want - 0.006, 1);
      expect(out).toBeCloseTo(last(model(Array(9600).fill(a), P)), 3);
    }
  });

  it('Makeup adds its gain on top; Ratio 20 holds loud sounds close to the Threshold', () => {
    const a = dbr(-6);
    const up = last(run(comp({ ...P, makeup: 6 }), { n: 9600, left: () => a }).l);
    expect(db(up)).toBeCloseTo(-20 + 14 / 4 + 6, 1);
    const wall = last(run(comp({ ...P, ratio: 20 }), { n: 9600, left: () => a }).l);
    expect(db(wall)).toBeCloseTo(-20 + 14 / 20, 1);
  });

  it('attack and release: a loud burst is squeezed over a few ms and let go over the release time', () => {
    const n = Math.round(0.8 * FS);
    const x = (i: number) =>
      (i < 0.1 * FS || i > 0.4 * FS ? 0.05 : 0.5) * Math.sin((2 * Math.PI * 500 * i) / FS);
    const xs = Array.from({ length: n }, (_, i) => x(i));
    const p = { ...P, attack: 10, release: 100 };
    const o = run(comp(p), { n, left: x });
    expect(maxAbsDiff(o.l, model(xs, p))).toBeLessThan(2e-3);
  });

  it('Threshold on a knob: full (0 dB) leaves a -6 dB sound alone, 0 (-50 dB) squeezes it hard', () => {
    const g = knobbed('dyn.compressor', 'threshold', { ratio: c(4), makeup: c(0) });
    const a = dbr(-6);
    const open = last(run(g, { n: 9600, left: () => a, controls: knobAt(1) }).l);
    expect(db(open)).toBeCloseTo(-6, 1);
    const hard = last(run(g, { n: 9600, left: () => a, controls: knobAt(0) }).l);
    expect(db(hard)).toBeCloseTo(-50 + 44 / 4, 1);
  });
});

describe('time.multitap', () => {
  it('4 echoes over 100 ms: taps at 25, 50, 75, 100 ms, each half the one before, then the pattern repeats', () => {
    const g = chain('time.multitap', { time: c(100), taps: c('4'), fade: c(50), feedback: c(50) });
    const o = run(g, { n: 10000, left: impulse() });
    const D = 4800;
    const want = new Map<number, number>();
    for (let i = 1; i <= 4; i++) {
      // ADR-030: the first echo plays at half level (ECHO_LEVEL); the feedback takes the last tap at full level.
      want.set((i * D) / 4, 0.25 * 0.5 ** (i - 1));
      want.set(D + (i * D) / 4, 0.125 * 0.5 ** (i - 1)); // the last tap (0.5) fed back at 50%
    }
    for (const [at, v] of want) expect(o.l[at], `sample ${at}`).toBeCloseTo(v, 3);
    const elsewhere = o.l.reduce((s, v, i) => (want.has(i) ? s : s + Math.abs(v)), 0);
    expect(elsewhere).toBeLessThan(1e-3);
  });

  it('3 echoes over 300 ms, Fade 100%, no repeats: three equal echoes at 100, 200, 300 ms and nothing after', () => {
    const g = chain('time.multitap', { time: c(300), taps: c('3'), fade: c(100), feedback: c(0) });
    const o = run(g, { n: 20000, left: impulse() });
    for (const at of [4800, 9600, 14400]) expect(o.l[at]).toBeCloseTo(0.25, 4); // half level (ADR-030)
    expect(rms(o.l.slice(14401))).toBe(0);
  });

  it('Time on a knob: the longest tap lands at knob x 300 ms (taps stay evenly spaced)', () => {
    const g = knobbed('time.multitap', 'time', { taps: c('2'), fade: c(100), feedback: c(0) });
    // Binding range 20..300 ms over the knob, normalized by the 300 ms maximum.
    const t = 20 / 300 + (1 - 20 / 300) * potReading(0.5);
    const o = run(g, { n: 15000, left: impulse(), controls: knobAt(0.5) });
    const centroid = (lo: number, hi: number) => {
      let s = 0;
      let w = 0;
      for (let i = lo; i < hi; i++) {
        s += i * (o.l[i] as number);
        w += o.l[i] as number;
      }
      return s / w;
    };
    const D = t * 14400;
    // Within 0.1 sample or 0.01%: the shortest time is added exactly and every scale encodes to the nearest S.15
    // step (emitRateShape 'nearest', emitDelayOffset; was within 1.5 samples, see delay-scale.test.ts).
    const bar = (d: number) => Math.max(0.1, d * 1e-4);
    expect(Math.abs(centroid(Math.floor(D) - 5, Math.floor(D) + 6) - D)).toBeLessThan(bar(D));
    expect(Math.abs(centroid(Math.floor(D / 2) - 5, Math.floor(D / 2) + 6) - D / 2)).toBeLessThan(bar(D / 2));
  });
});

describe('time.pingpong', () => {
  const pp = (params: Record<string, ParamBinding>) =>
    patch(
      [
        ['in', 'io.input'],
        ['b', 'time.pingpong', params],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['b.l', 'out.l'],
        ['b.r', 'out.r'],
      ],
    );

  it('echoes alternate left, right, left, right; each pair is Feedback times the one before', () => {
    const o = run(pp({ time: c(50), feedback: c(50), mix: c(100) }), { n: 12000, left: impulse() });
    const D = 2400;
    expect(o.l[D]).toBeCloseTo(0.5, 4);
    expect(o.r[2 * D]).toBeCloseTo(0.5, 4);
    expect(o.l[3 * D]).toBeCloseTo(0.25, 3);
    expect(o.r[4 * D]).toBeCloseTo(0.25, 3);
    const total = (xs: number[]) => xs.reduce((s, v) => s + Math.abs(v), 0);
    expect(total(o.l) - 0.75).toBeLessThan(1e-3); // nothing else on the left
    expect(total(o.r) - 0.75).toBeLessThan(1e-3);
  });

  it('Mix 0% is the dry sound on both sides; Mix 50% is half dry, half echo', () => {
    const x = sine(300, 0.4);
    const dry = run(pp({ mix: c(0) }), { n: 2000, left: x });
    for (let i = 0; i < 2000; i += 7) {
      expect(dry.l[i]).toBeCloseTo(Math.fround(x(i)), 6);
      expect(dry.r[i]).toBeCloseTo(Math.fround(x(i)), 6);
    }
    const half = run(pp({ time: c(20), feedback: c(0), mix: c(50) }), { n: 2000, left: x });
    for (let i = 960; i < 2000; i += 7) expect(half.l[i]).toBeCloseTo((x(i) + x(i - 960)) / 2, 3);
  });
});

describe('time.comb', () => {
  it('5 ms, Feedback 70%: repeats every 240 samples, each 0.7 times the one before', () => {
    const o = run(chain('time.comb', { time: c(5), feedback: c(70) }), { n: 1000, left: impulse() });
    for (let k = 0; k < 4; k++) expect(o.l[k * 240], `repeat ${k}`).toBeCloseTo(0.5 * 0.7 ** k, 3);
    expect(o.l[120]).toBe(0);
  });

  it('H = 1 / (1 - g z^-D): +10.5 dB at 200 Hz (the ring), -4.6 dB halfway between', () => {
    const g = chain('time.comb', { time: c(5), feedback: c(70) });
    const want = (hz: number, fb: number) =>
      db(1 / cabs(cadd([1, 0], cscale(zPow(hz, 240), -q15(fb / 100)))));
    for (const hz of [100, 200, 300, 450]) expect(gainDb(g, hz, 0.02)).toBeCloseTo(want(hz, 70), 1);
    expect(gainDb(g, 200, 0.02)).toBeCloseTo(db(1 / 0.3), 0);
    const neg = chain('time.comb', { time: c(5), feedback: c(-70) });
    for (const hz of [100, 200]) expect(gainDb(neg, hz, 0.02)).toBeCloseTo(want(hz, -70), 1);
    expect(gainDb(neg, 100, 0.02)).toBeGreaterThan(9); // the ring moves an octave down
  });

  it('Time on a knob: knob at full rings at 1 / 25 ms = 40 Hz', () => {
    const g = knobbed('time.comb', 'time', { feedback: c(70) });
    const o = run(g, { n: 4000, left: impulse(), controls: knobAt(1) });
    const D = potReading(1) * 1200; // controlled time t x 25 ms (1200 samples at 48 kHz)
    const peak = o.l.slice(D - 3, D + 4).reduce((s, v) => s + v, 0);
    expect(peak).toBeCloseTo(0.35, 2);
  });
});

describe('time.allpass', () => {
  it('impulse response g, 1 - g^2, -g(1 - g^2), g^2(1 - g^2) at 0, D, 2D, 3D (H = (g + z^-D) / (1 + g z^-D))', () => {
    const o = run(chain('time.allpass', { time: c(5), amount: c(60) }), { n: 1000, left: impulse() });
    const g = 0.6;
    const want = [g, 1 - g * g, -g * (1 - g * g), g * g * (1 - g * g)];
    want.forEach((w, k) => expect(o.l[k * 240], `k = ${k}`).toBeCloseTo(0.5 * w, 3));
    expect(o.l[100]).toBe(0);
  });

  it('every pitch passes at the same level', () => {
    const g = chain('time.allpass', { time: c(5), amount: c(60) });
    for (const hz of [150, 200, 1000, 3333]) expect(gainDb(g, hz, 0.3)).toBeCloseTo(0, 1);
  });

  it('Amount on a knob: knob at 0 is a pure delay (g = 0)', () => {
    const g = knobbed('time.allpass', 'amount', { time: c(5) });
    const o = run(g, { n: 600, left: impulse(), controls: knobAt(0) });
    expect(o.l[0]).toBeCloseTo(0, 6);
    expect(o.l[240]).toBeCloseTo(0.5, 3);
    expect(o.l[480]).toBeCloseTo(0, 6);
  });
});

/** Float model of the documented network: 4 combs (25.1, 26.9, 28.3, 29.7 ms) in parallel, 2 all-passes (5, 1.7 ms, 0.5). */
function reverbModel(xs: number[], decayPct: number, tonePct: number, fs = FS): number[] {
  const len = (ms: number) => Math.max(1, Math.round((ms * fs) / 1000));
  const combs = [25.1, 26.9, 28.3, 29.7].map(len);
  const aps = [5.0, 1.7].map(len);
  const g = q15(0.7 + (0.28 * decayPct) / 100);
  const a = Math.round(0.5 * (tonePct / 100) * 65536) / 65536;
  const cw = combs.map(() => new Array<number>(xs.length).fill(0));
  const aw = aps.map(() => new Array<number>(xs.length).fill(0));
  const at = (w: number[], i: number) => (i >= 0 ? (w[i] as number) : 0);
  return xs.map((x, n) => {
    const xin = q15(0.125) * x;
    let sum = 0;
    combs.forEach((d, i) => {
      const w = cw[i]!;
      const y = (1 - a) * at(w, n - d) + a * at(w, n - d - 1);
      sum = i === 0 ? y : clamp1(y + sum);
      w[n] = mem(clamp1(g * y + xin));
    });
    aps.forEach((d, i) => {
      const w = aw[i]!;
      const t = at(w, n - d);
      const v = clamp1(sum - 0.5 * t);
      w[n] = mem(v);
      sum = clamp1(q15(0.5) * v + t);
    });
    return sum;
  });
}

describe('time.reverb', () => {
  const verb = (decay: number, tone: number, mix = 100) =>
    chain('time.reverb', { decay: c(decay), tone: c(tone), mix: c(mix) });

  it('the impulse response matches the documented network sample by sample (Decay 50%, Tone 0% and 60%)', () => {
    const n = Math.round(0.5 * FS);
    const xs = Array.from({ length: n }, (_, i) => impulse()(i));
    for (const tone of [0, 60]) {
      const o = run(verb(50, tone), { n, left: impulse() });
      expect(maxAbsDiff(o.l, reverbModel(xs, 50, tone)), `tone ${tone}`).toBeLessThan(2e-4);
      expect(max(o.l.map(Math.abs))).toBeGreaterThan(0.01);
    }
  });

  /** Decay rate of the tail in dB per second, from the energy of 50 ms windows at t1 and t2 seconds. */
  function slope(xs: number[], t1: number, t2: number): number {
    const e = (t: number) => {
      const i = Math.round(t * FS);
      return 10 * Math.log10(xs.slice(i, i + 2400).reduce((s, v) => s + v * v, 0));
    };
    return (e(t2) - e(t1)) / (t2 - t1);
  }

  it('reverb time (60 dB of decay) matches the docs: about 0.6 s at 0%, 1 s at 50%, about 10 s at 100%', () => {
    // A noise burst excites every comb; the slowest comb (29.7 ms, g per pass) sets the tail: 20 log10(g) / 0.0297 dB/s.
    let seed = 1;
    const noise = (i: number) => {
      if (i >= 2400) return 0;
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed / 2147483648 - 0.5) * 0.5;
    };
    const cases: Array<[number, number, number, number, number]> = [
      // decay %, window t1, t2, T60 lower and upper bounds (s)
      // windows stay within ~40 dB of the start, above the floor that 16-bit delay memory leaves
      [0, 0.1, 0.3, 0.5, 0.65],
      [50, 0.2, 0.6, 1.0, 1.25],
      // ADR-030: feedback writes round toward zero, so the quiet end of a long tail dies a little sooner (0.5-2.5 s
      // measured 9.9 s before, 8.9 s after); the first second still gives 9.3 s.
      [100, 0.5, 1.5, 8.5, 11.5],
    ];
    for (const [decay, t1, t2, lo, hi] of cases) {
      seed = 1;
      const n = Math.round((t2 + 0.1) * FS);
      const o = run(verb(decay, 0), { n, left: noise });
      const t60 = -60 / slope(o.l, t1, t2);
      const g = q15(0.7 + (0.28 * decay) / 100);
      const slowest = -60 / ((20 * Math.log10(g)) / (Math.round(29.7 * 48) / FS));
      expect(t60, `decay ${decay}%`).toBeGreaterThan(lo);
      expect(t60, `decay ${decay}%`).toBeLessThan(hi);
      expect(t60 / slowest, `decay ${decay}%`).toBeGreaterThan(0.85);
      expect(t60 / slowest, `decay ${decay}%`).toBeLessThan(1.1);
    }
  });

  it('Tone darkens the tail: less high-frequency energy at 100% than at 0%', () => {
    const n = Math.round(0.8 * FS);
    const hf = (xs: number[]) => {
      const tail = xs.slice(Math.round(0.4 * FS));
      const diff = tail.slice(1).map((v, i) => v - tail[i]!);
      return rms(diff) / rms(tail);
    };
    const bright = run(verb(60, 0), { n, left: impulse() }).l;
    const dark = run(verb(60, 100), { n, left: impulse() }).l;
    expect(db(hf(dark) / hf(bright))).toBeLessThan(-6);
  });

  it('Mix 0% is the dry sound; Decay on a knob at 0.5 equals the constant 50% setting', () => {
    const dry = run(verb(50, 30, 0), { n: 500, left: sine(440, 0.5) });
    for (let i = 0; i < 500; i++) expect(dry.l[i]).toBeCloseTo(Math.fround(sine(440, 0.5)(i)), 6);
    const n = 9600;
    const knob = run(knobbed('time.reverb', 'decay', { tone: c(0), mix: c(100) }), {
      n,
      left: impulse(),
      controls: knobAt(0.5),
    }).l;
    const fixed = run(verb(100 * potReading(0.5), 0), { n, left: impulse() }).l;
    expect(maxAbsDiff(knob, fixed)).toBeLessThan(2e-4);
  });
});

describe('util.pan', () => {
  const pan = (params: Record<string, ParamBinding>, knob = false) => {
    const nodes: NodeSpec[] = [
      ['in', 'io.input'],
      ['b', 'util.pan', params],
      ['out', 'io.output'],
    ];
    const wires: Array<[string, string]> = [
      ['in.l', 'b.in'],
      ['b.l', 'out.l'],
      ['b.r', 'out.r'],
    ];
    if (knob) {
      nodes.push(['k', 'control.pot', { smooth: c(false) }]);
      wires.push(['k.out', 'b.pan']);
    }
    return patch(nodes, wires);
  };
  const x = sine(500, 0.6);
  const check = (o: { l: number[]; r: number[] }, gl: number, gr: number, digits = 4) => {
    for (let i = 0; i < 400; i += 3) {
      expect(o.l[i]).toBeCloseTo(gl * x(i), digits);
      expect(o.r[i]).toBeCloseTo(gr * x(i), digits);
    }
  };

  it('equal power: centre gives cos 45 = 0.707 to each side; -100% is left only; +50% is cos/sin 67.5 degrees', () => {
    check(run(pan({ pan: c(0) }), { n: 400, left: x }), Math.SQRT1_2, Math.SQRT1_2);
    check(run(pan({ pan: c(-100) }), { n: 400, left: x }), 1, 0);
    const th = (1.5 * Math.PI) / 4;
    check(run(pan({ pan: c(50) }), { n: 400, left: x }), Math.cos(th), Math.sin(th));
  });

  it('Flip turns a side upside down; with both sides flipped at the centre, adding them cancels nothing', () => {
    check(run(pan({ pan: c(0), invertR: c(true) }), { n: 400, left: x }), Math.SQRT1_2, -Math.SQRT1_2);
    check(run(pan({ pan: c(-100), invertL: c(true) }), { n: 400, left: x }), -1, 0);
    check(
      run(pan({ pan: c(0), invertL: c(true), invertR: c(true) }), { n: 400, left: x }),
      -Math.SQRT1_2,
      -Math.SQRT1_2,
    );
  });

  it('on a knob the gains follow 1.5u - 0.5u^3 (within 0.02 of the sine law): left at 0, centre at 0.5, right at 1', () => {
    const curve = (u: number) => 1.5 * u - 0.5 * u ** 3;
    for (const p of [0, 0.5, 1]) {
      const u = (2 * potReading(p) - 1 + 1) / 2;
      const o = run(pan({}, true), { n: 400, left: x, controls: knobAt(p) });
      check(o, curve(1 - u), curve(u), 2);
      expect(Math.abs(curve(u) - Math.sin((Math.PI / 2) * u))).toBeLessThan(0.02);
    }
  });
});

describe('sample-rate correctness: coefficients follow globals.sampleRate (32 kHz and 44.1 kHz)', () => {
  /** Same patch, another rate: lowering hands `globals.sampleRate` to every block's codegen. */
  const at = (g: PatchGraph, fs: number): PatchGraph => ({ ...g, globals: { ...g.globals, sampleRate: fs } });

  for (const fs of [32000, 44100]) {
    it(`${fs} Hz: Tone Filter low-pass at 1 kHz is -3 dB at 1 kHz and follows k / (1 - (1 - k) z^-1)`, () => {
      const g = at(chain('filter.onepole', { mode: c('lowpass'), freq: c(1000) }), fs);
      for (const hz of [250, 1000, 4000])
        expect(gainDb(g, hz, 0.4)).toBeCloseTo(db(cabs(lpH(1000, hz, fs))), 1);
      expect(gainDb(g, 1000, 0.4)).toBeCloseTo(-3, 0);
    });

    it(`${fs} Hz: Delay 10 ms comes back after ${Math.round(0.01 * fs)} samples`, () => {
      const g = at(chain('time.delay', { time: c(10), feedback: c(0) }), fs);
      const o = run(g, { n: 1000, left: impulse() });
      const D = Math.round(0.01 * fs);
      expect(o.l[D]).toBeCloseTo(0.5, 4);
      expect(o.l.reduce((s, v) => s + Math.abs(v), 0)).toBeCloseTo(0.5, 3);
    });

    it(`${fs} Hz: LFO at 2 Hz repeats every ${fs / 2} samples`, () => {
      const g = at(
        patch(
          [
            ['in', 'io.input'],
            ['lfo', 'control.lfo', { rate: c(2) }],
            ['m', 'util.mixer'],
            ['out', 'io.output'],
          ],
          [
            ['in.l', 'm.wet'],
            ['lfo.out', 'm.mix'],
            ['m.out', 'out.l'],
          ],
        ),
        fs,
      );
      const o = run(g, { n: Math.round(1.3 * fs), left: () => 0.5 });
      const ups: number[] = [];
      for (let i = 1; i < o.l.length; i++) if (o.l[i - 1]! < 0.25 && o.l[i]! >= 0.25) ups.push(i);
      expect(ups.length).toBeGreaterThanOrEqual(2);
      expect(Math.abs(ups[1]! - ups[0]! - fs / 2)).toBeLessThanOrEqual(2);
    });

    it(`${fs} Hz: the Small Reverb sizes its lines in ms, so it still matches its documented network`, () => {
      const n = Math.round(0.25 * fs);
      const xs = Array.from({ length: n }, (_, i) => impulse()(i));
      const o = run(at(chain('time.reverb', { decay: c(50), tone: c(30), mix: c(100) }), fs), {
        n,
        left: impulse(),
      });
      expect(maxAbsDiff(o.l, reverbModel(xs, 50, 30, fs))).toBeLessThan(2e-4);
    });
  }
});
