/**
 * Audio assertions (brief §5 gate 5) for the DC blocker, resonant (state-variable) filter, vibrato, flanger,
 * phaser and envelope follower. Real lower -> compile -> assemble -> emulator; expected numbers come from the
 * difference equations and transfer functions written in each block's docs, re-derived here.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { c, chain, db, FS, gainDb, last, patch, rms, run, sine } from './harness.ts';

const max = (xs: number[]) => xs.reduce((a, b) => Math.max(a, b), -Infinity);
const min = (xs: number[]) => xs.reduce((a, b) => Math.min(a, b), Infinity);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Complex helpers for transfer functions. */
type C = [number, number];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const cabs = (a: C) => Math.hypot(a[0], a[1]);
const zInv = (hz: number): C => [Math.cos((2 * Math.PI * hz) / FS), -Math.sin((2 * Math.PI * hz) / FS)];

/**
 * Sawtooth with a known slope: through a pure (interpolated) delay, the output reveals the delay in samples,
 * d = (x[n] - y[n]) * P, wherever the last D + 4 samples hold no wrap.
 */
const P = 1024;
const saw = (i: number) => (i % P) / P - 0.5;
function delayReadout(g: PatchGraph, n: number, D: number): Array<[number, number]> {
  const o = run(g, { n, left: saw });
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) if (i % P >= D + 4) out.push([i, (saw(i) - (o.l[i] as number)) * P]);
  return out;
}
function checkSweep(ds: Array<[number, number]>, D: number, rateHz: number): void {
  const vals = ds.map(([, d]) => d);
  expect(min(vals)).toBeGreaterThan(-0.5);
  expect(min(vals)).toBeLessThan(1.5);
  expect(max(vals)).toBeLessThan(D + 0.5);
  expect(max(vals)).toBeGreaterThan(D - 1.5);
  const ups: number[] = [];
  for (let k = 1; k < ds.length; k++) if (ds[k - 1]![1] < D / 2 && ds[k]![1] >= D / 2) ups.push(ds[k]![0]);
  expect(ups.length).toBeGreaterThanOrEqual(2);
  expect(Math.abs(ups[1]! - ups[0]! - FS / rateHz)).toBeLessThanOrEqual(P);
}

describe('filter.dcblock', () => {
  it('removes a steady offset and leaves a 1 kHz tone at full level', () => {
    const n = FS;
    const o = run(chain('filter.dcblock'), { n, left: (i) => 0.3 + sine(1000, 0.2)(i) });
    const tail = o.l.slice(n - 4800);
    expect(Math.abs(mean(tail))).toBeLessThan(1e-3);
    const ref = Array.from({ length: 4800 }, (_, i) => sine(1000, 0.2)(n - 4800 + i));
    expect(db(rms(tail) / rms(ref))).toBeGreaterThan(-0.05);
  });

  it('is a one-pole high-pass: about -3 dB at its 10 Hz cutoff (H = a(1 - z^-1) / (1 - a z^-1))', () => {
    // The coefficient k = 1 - a is an S.15 immediate (IS p.21), so a is k rounded to 1/32768 (about 0.03 Hz).
    const a = 1 - Math.round((1 - Math.exp((-2 * Math.PI * 10) / FS)) * 32768) / 32768;
    const w = (2 * Math.PI * 10) / FS;
    const want = db((a * 2 * Math.sin(w / 2)) / Math.sqrt(1 - 2 * a * Math.cos(w) + a * a));
    // 0.1 s of settling is 6 time constants at 10 Hz; the leftover transient is worth < 0.1 dB.
    expect(Math.abs(gainDb(chain('filter.dcblock', { freq: c(10) }), 10) - want)).toBeLessThan(0.1);
  });
});

describe('filter.svf (Resonant Filter)', () => {
  /** Float model of the documented loop: lp += f bp; hp = x - lp - q bp; bp += f hp. */
  function model(mode: string, fc: number, Q: number, hz: number): number {
    const f = 2 * Math.sin((Math.PI * fc) / FS);
    const q = 1 / Q;
    let lp = 0;
    let bp = 0;
    const n = Math.round(FS * 0.3);
    const outs: number[] = [];
    const refs: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = sine(hz)(i);
      lp += f * bp;
      const hp = x - lp - q * bp;
      bp += f * hp;
      const y = mode === 'lowpass' ? lp : mode === 'highpass' ? hp : mode === 'notch' ? hp + lp : q * bp;
      if (i >= n / 2) {
        outs.push(y);
        refs.push(x);
      }
    }
    return db(rms(outs) / rms(refs));
  }
  const svf = (mode: string, q = 0.707, freq = 1000) =>
    chain('filter.svf', { mode: c(mode), q: c(q), freq: c(freq) });

  it('low-pass 1 kHz: -3 dB at the cutoff, 12 dB per octave above, flat below', () => {
    const g = svf('lowpass');
    expect(gainDb(g, 1000)).toBeCloseTo(-3, 0);
    expect(gainDb(g, 4000)).toBeLessThanOrEqual(-20);
    expect(gainDb(g, 125)).toBeGreaterThan(-0.2);
    for (const hz of [250, 1000, 2000, 4000])
      expect(gainDb(g, hz)).toBeCloseTo(model('lowpass', 1000, 0.707, hz), 1);
  });

  it('high-pass 1 kHz: -3 dB at the cutoff, at least 20 dB down two octaves below', () => {
    const g = svf('highpass');
    expect(gainDb(g, 1000)).toBeCloseTo(-3, 0);
    expect(gainDb(g, 250)).toBeLessThanOrEqual(-20);
    for (const hz of [250, 1000, 4000])
      expect(gainDb(g, hz)).toBeCloseTo(model('highpass', 1000, 0.707, hz), 1);
  });

  it('band-pass, Resonance 3: 0 dB at the cutoff (scaled by 1/Q), at least 8 dB down an octave away', () => {
    const g = svf('bandpass', 3);
    expect(gainDb(g, 1000)).toBeCloseTo(0, 0);
    expect(gainDb(g, 500)).toBeLessThanOrEqual(-8);
    expect(gainDb(g, 2000)).toBeLessThanOrEqual(-8);
    for (const hz of [500, 1000, 2000]) expect(gainDb(g, hz)).toBeCloseTo(model('bandpass', 1000, 3, hz), 1);
  });

  it('notch: at least 25 dB deep at the cutoff, about flat far from it', () => {
    const g = svf('notch');
    expect(gainDb(g, 1000)).toBeLessThanOrEqual(-25);
    expect(gainDb(g, 125)).toBeGreaterThan(-0.5);
    expect(gainDb(g, 8000)).toBeGreaterThan(-0.5);
  });

  it('low-pass Resonance 4 peaks near +12 dB at the cutoff (the peak is about Q times the input)', () => {
    const g = svf('lowpass', 4);
    expect(gainDb(g, 1000, 0.1)).toBeCloseTo(db(4), 0);
  });

  it('stays stable at the extremes: Resonance 10 at 6 kHz rings and then dies away', () => {
    const o = run(svf('lowpass', 10, 6000), { n: 24000, left: (i) => (i === 0 ? 0.5 : 0) });
    expect(rms(o.l.slice(0, 1000))).toBeGreaterThan(1e-3);
    expect(rms(o.l.slice(20000))).toBeLessThan(1e-5);
  });
});

describe('mod.vibrato', () => {
  it('the output is the input delayed by 0..Depth (1 ms = 48 samples), sweeping at Speed', () => {
    const ds = delayReadout(chain('mod.vibrato', { rate: c(2), depth: c(1) }), Math.round(1.2 * FS), 48);
    checkSweep(ds, 48, 2);
  });
});

describe('mod.flanger', () => {
  it('Mix 100%, no feedback: the copy is delayed by 0..Sweep (3 ms = 144 samples) at Speed', () => {
    const g = chain('mod.flanger', { rate: c(1), depth: c(3), feedback: c(0), mix: c(100) });
    checkSweep(delayReadout(g, Math.round(2.3 * FS), 144), 144, 1);
  });

  it('feedback 50%: repeats every d + 1 samples, each half the one before (negative flips the sign)', () => {
    // Speed 0.05 Hz barely moves in 200 samples: the delay is D/2 = 24 samples (LFO starts at 0, sin = 0).
    // The line is fed (1 - |fb|) * in + fb * copy (level compensation), so the first copy is 0.5 * (1 - |fb|).
    for (const fb of [50, -50]) {
      const g = chain('mod.flanger', { rate: c(0.05), depth: c(1), feedback: c(fb), mix: c(100) });
      const o = run(g, { n: 400, left: (i) => (i === 100 ? 0.5 : 0) });
      const around = (k: number) => o.l.slice(k - 2, k + 3).reduce((s, v) => s + v, 0);
      const first = 0.5 * (1 - Math.abs(fb) / 100);
      expect(around(124)).toBeCloseTo(first, 2);
      expect(around(149)).toBeCloseTo((first * fb) / 100, 2);
      expect(around(174)).toBeCloseTo(first * (fb / 100) ** 2, 2);
    }
  });

  it('Mix 50%: half original, half copy', () => {
    const n = 4800;
    const wet = run(chain('mod.flanger', { feedback: c(0), mix: c(100) }), { n, left: sine(300) }).l;
    const half = run(chain('mod.flanger', { feedback: c(0), mix: c(50) }), { n, left: sine(300) }).l;
    for (let i = 0; i < n; i += 13) expect(half[i]).toBeCloseTo((sine(300)(i) + (wet[i] as number)) / 2, 3);
  });
});

describe('mod.phaser', () => {
  // Each stage is H(z) = (a + z^-1) / (1 + a z^-1); a = (t - 1) / (t + 1), t = tan(pi f / fs) puts its
  // -90 degree point at f. Depth 0 holds a at the middle of the 150..2500 Hz sweep.
  const aOf = (hz: number) => {
    const t = Math.tan((Math.PI * hz) / FS);
    return (t - 1) / (t + 1);
  };
  const aMid = (aOf(150) + aOf(2500)) / 2;
  const tMid = (1 + aMid) / (1 - aMid); // tan(pi fMid / fs)
  const stageH = (hz: number): C => {
    const z = zInv(hz);
    return cdiv([aMid + z[0], z[1]], [1 + aMid * z[0], aMid * z[1]]);
  };
  const chainH = (hz: number, stages: number): C => {
    let h: C = [1, 0];
    for (let i = 0; i < stages; i++) h = cmul(h, stageH(hz));
    return h;
  };
  /** Frequency where one stage shifts the phase by `deg` degrees: tan(pi f/fs) = tMid * tan(deg/2). */
  const fAt = (deg: number) => (FS / Math.PI) * Math.atan(tMid * Math.tan(((deg / 2) * Math.PI) / 180));
  const still = (params: Record<string, ParamBinding>) =>
    chain('mod.phaser', { rate: c(0.05), depth: c(0), feedback: c(0), ...params });

  it('Mix 100%, no feedback: all-pass, every pitch comes through at full level', () => {
    const g = still({ mix: c(100) });
    for (const hz of [200, 1000, 5000]) expect(gainDb(g, hz)).toBeCloseTo(0, 1);
  });

  it('Mix 50%: 2 stages notch where one stage shifts 90 degrees, 4 stages where each shifts 45 and 135', () => {
    expect(gainDb(still({ mix: c(50), stages: c('2') }), fAt(90))).toBeLessThanOrEqual(-25);
    const four = still({ mix: c(50), stages: c('4') });
    expect(gainDb(four, fAt(45))).toBeLessThanOrEqual(-25);
    expect(gainDb(four, fAt(135))).toBeLessThanOrEqual(-25);
    for (const hz of [100, 1000, 6000]) {
      const h = chainH(hz, 4);
      expect(gainDb(four, hz)).toBeCloseTo(db(cabs([(1 + h[0]) / 2, h[1] / 2])), 1);
    }
  });

  it('feedback 50%: Y = 0.5 H^4 X / (1 - 0.5 z^-1 H^4) (feedback from the previous sample, input scaled by 1 - 0.5)', () => {
    const g = still({ mix: c(100), feedback: c(50) });
    for (const hz of [300, 1000, 3000]) {
      const h4 = chainH(hz, 4);
      const den: C = [1, 0];
      const zh = cmul(zInv(hz), h4);
      const want = 0.5 * cabs(cdiv(h4, [den[0] - 0.5 * zh[0], -0.5 * zh[1]]));
      expect(gainDb(g, hz)).toBeCloseTo(db(want), 1);
    }
  });

  it('Speed 1 Hz, Depth 100%: a 1 kHz tone swells and dips by more than 15 dB, once per second', () => {
    const g = chain('mod.phaser', { rate: c(1), depth: c(100), feedback: c(0), mix: c(50) });
    const n = Math.round(2.2 * FS);
    const o = run(g, { n, left: sine(1000) });
    const win = 480;
    const lev = (k: number) => db(rms(o.l.slice(k, k + win)) / (0.5 / Math.SQRT2));
    const levels = Array.from({ length: Math.floor((n - win) / win) }, (_, i) => lev(i * win));
    expect(max(levels) - min(levels)).toBeGreaterThan(15);
    for (const k of [4800, 14400, 24000, 33600]) expect(lev(k + FS)).toBeCloseTo(lev(k), 0);
  });
});

describe('dyn.envelope', () => {
  /** in.l -> follower; its control output drives a Mixer whose Wet is in.r = 0.5, so out.l = 0.5 * env. */
  const env = (params: Record<string, ParamBinding>, left: (i: number) => number, n: number) =>
    run(
      patch(
        [
          ['in', 'io.input'],
          ['e', 'dyn.envelope', params],
          ['m', 'util.mixer'],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'e.in'],
          ['in.r', 'm.wet'],
          ['e.out', 'm.mix'],
          ['m.out', 'out.l'],
        ],
      ),
      { n, left, right: () => 0.5 },
    ).l.map((v) => v / 0.5);

  it('attack 5 ms: a step to 0.5 is 63% there after 240 samples; release 150 ms: 37% left after 7200', () => {
    const v = env({ attack: c(5), release: c(150), gain: c(0) }, (i) => (i < 4800 ? 0.5 : 0), 4800 + 7300);
    const kA = 1 - Math.exp(-1 / 240);
    expect(v[239]).toBeCloseTo(0.5 * (1 - (1 - kA) ** 240), 3);
    expect(v[4799]).toBeCloseTo(0.5, 3);
    expect(v[4800 + 7199]).toBeCloseTo(0.5 * Math.exp(-1), 2);
  });

  it('follows the size of the sound, not its sign', () => {
    const v = env({ gain: c(0) }, () => -0.5, 4800);
    expect(last(v)).toBeCloseTo(0.5, 3);
  });

  it('a 200 Hz tone of size 0.4 settles between its average size (2 x 0.4 / pi) and its peak', () => {
    const v = env({ attack: c(5), release: c(500), gain: c(0) }, sine(200, 0.4), FS);
    const tail = v.slice(FS - 4800);
    expect(min(tail)).toBeGreaterThan((2 * 0.4) / Math.PI);
    expect(max(tail)).toBeLessThan(0.4);
  });

  it('Sensitivity 12 dB multiplies by 3.98 and never goes above full', () => {
    expect(last(env({ gain: c(12) }, () => 0.1, 9600))).toBeCloseTo(0.1 * 10 ** (12 / 20), 2);
    const loud = last(env({ gain: c(12) }, () => 0.5, 9600));
    expect(loud).toBeGreaterThan(0.999);
    expect(loud).toBeLessThanOrEqual(1);
  });
});
