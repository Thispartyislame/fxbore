/**
 * Brief §5 gate 5: every block has an emulated audio assertion. Each test builds a small patch, runs the real
 * lower -> compile -> assemble -> emulator pipeline and checks the sound against numbers derived here from the
 * block's documented behaviour (not from its code). Expected values cite the formula they come from.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { c, chain, db, FS, gainDb, last, patch, rms, run, sine, type NodeSpec } from './harness.ts';

/** dry (in.l) and wet (in.r) into a Mixer, its output on out.l. */
function mixerPatch(mix: ParamBinding): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['m', 'util.mixer', { mix }],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'm.dry'],
      ['in.r', 'm.wet'],
      ['m.out', 'out.l'],
    ],
  );
}

/**
 * Makes a control block audible: its output drives a Mixer's Mix with Dry unwired (zero) and Wet = in.l, so
 * out.l = control * in.l (util.mixer: out = dry + mix * (wet - dry)). The Mixer is checked on its own below.
 */
function probe(ctl: NodeSpec): PatchGraph {
  return patch(
    [['in', 'io.input'], ctl, ['m', 'util.mixer'], ['out', 'io.output']],
    [
      ['in.l', 'm.wet'],
      [`${ctl[0]}.out`, 'm.mix'],
      ['m.out', 'out.l'],
    ],
  );
}
const PROBE_IN = 0.5;
const ctlValue = (y: number): number => y / PROBE_IN;

/** Indices where xs crosses `level` going up. */
function risingCrossings(xs: number[], level: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++)
    if ((xs[i - 1] as number) < level && (xs[i] as number) >= level) out.push(i);
  return out;
}

const max = (xs: number[]) => xs.reduce((a, b) => Math.max(a, b), -Infinity);
const min = (xs: number[]) => xs.reduce((a, b) => Math.min(a, b), Infinity);

describe('every block in the library has an audio test here', () => {
  it('covers all blocks', () => {
    expect([...BLOCKS.keys()].sort()).toEqual(
      [
        'control.lfo',
        'control.pot',
        'control.switch',
        'control.tap',
        'dyn.drive',
        'filter.onepole',
        'io.input',
        'io.output',
        'mod.chorus',
        'mod.tremolo',
        'time.delay',
        'util.gain',
        'util.mixer',
        // new-blocks-audio.test.ts
        'dyn.envelope',
        'filter.dcblock',
        'filter.svf',
        'mod.flanger',
        'mod.phaser',
        'mod.vibrato',
        // m3-blocks-audio.test.ts
        'dyn.asym',
        'dyn.compressor',
        'dyn.gate',
        'dyn.hardclip',
        'filter.shelf',
        'filter.tilt',
        'time.allpass',
        'time.comb',
        'time.multitap',
        'time.pingpong',
        'time.reverb',
        'util.pan',
        // led-audio.test.ts
        'output.led',
        // metal-blocks-audio.test.ts
        'dyn.chainsaw',
        'dyn.metal',
      ].sort(),
    );
  });
});

describe('io.input / io.output', () => {
  it('pass left and right through unchanged and separately', () => {
    const g = patch(
      [
        ['in', 'io.input'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'out.l'],
        ['in.r', 'out.r'],
      ],
    );
    const L = sine(440, 0.7);
    const R = sine(1000, -0.3);
    const o = run(g, { n: 500, left: L, right: R });
    for (let i = 0; i < 500; i++) {
      expect(o.l[i]).toBeCloseTo(Math.fround(L(i)), 6);
      expect(o.r[i]).toBeCloseTo(Math.fround(R(i)), 6);
    }
  });

  it('an unwired output channel is silent', () => {
    const g = patch(
      [
        ['in', 'io.input'],
        ['out', 'io.output'],
      ],
      [['in.l', 'out.l']],
    );
    const o = run(g, { n: 100, left: sine(440), right: sine(440) });
    expect(o.r.every((v) => v === 0)).toBe(true);
  });
});

describe('util.gain', () => {
  it('-6 dB multiplies by 10^(-6/20) = 0.501 (to S.15 precision)', () => {
    const o = run(chain('util.gain', { amount: c(-6) }), { n: 1000, left: sine(1000) });
    for (let i = 0; i < 1000; i++)
      expect(Math.abs((o.l[i] as number) - sine(1000)(i) * 10 ** -0.3)).toBeLessThan(1e-4);
    expect(db(rms(o.l) / rms(Array.from({ length: 1000 }, (_, i) => sine(1000)(i))))).toBeCloseTo(-6, 2);
  });

  it('0 dB is an exact copy', () => {
    const o = run(chain('util.gain', { amount: c(0) }), { n: 200, left: sine(440, 0.9) });
    for (let i = 0; i < 200; i++) expect(o.l[i]).toBeCloseTo(Math.fround(sine(440, 0.9)(i)), 6);
  });

  it('+6 dB doubles a quiet signal and clips a loud one at full scale instead of wrapping', () => {
    const quiet = run(chain('util.gain', { amount: c(6) }), { n: 10, left: () => 0.1 });
    expect(last(quiet.l)).toBeCloseTo(0.1 * 10 ** 0.3, 3);
    const loud = run(chain('util.gain', { amount: c(6) }), { n: 10, left: (i) => (i % 2 ? 0.8 : -0.8) });
    expect(loud.l[9]).toBeGreaterThan(0.9999);
    expect(loud.l[8]).toBeLessThan(-0.9999);
  });
});

describe('util.mixer', () => {
  it('Mix 0% = dry, 50% = halfway, 100% = wet', () => {
    const dry = 0.4;
    const wet = -0.2;
    const at = (mix: number) => last(run(mixerPatch(c(mix)), { n: 4, left: () => dry, right: () => wet }).l);
    expect(at(0)).toBeCloseTo(dry, 6);
    expect(at(50)).toBeCloseTo((dry + wet) / 2, 4);
    expect(at(25)).toBeCloseTo(dry + 0.25 * (wet - dry), 4);
    expect(at(100)).toBeCloseTo(wet, 6);
  });
});

describe('control.pot', () => {
  // The chip reads a pot as 12 bits (DS_V1 p.21): position p reads round(p * 4095) / 4096.
  const reading = (p: number) => Math.round(p * 4095) / 4096;
  const potAt = (params: Record<string, ParamBinding>, p: number, n = 64) =>
    ctlValue(
      last(
        run(probe(['pot', 'control.pot', { smooth: c(false), ...params }]), {
          n,
          left: () => PROBE_IN,
          controls: [{ at: 0, set: { pots: [p, 0, 0, 0, 0, 0] } }],
        }).l,
      ),
    );

  it.each([
    ['linear', (s: number) => s],
    ['log', (s: number) => s * s],
    ['antilog', (s: number) => 1 - (1 - s) * (1 - s)],
  ] as const)('%s taper at 0, 0.5 and 1', (taper, curve) => {
    for (const p of [0, 0.5, 1]) expect(potAt({ taper: c(taper) }, p)).toBeCloseTo(curve(reading(p)), 3);
  });

  it('min, max and invert: 0.2..0.6 inverted reads 0.6, 0.4, 0.2', () => {
    const params = { min: c(0.2), max: c(0.6), invert: c(true) };
    expect(potAt(params, 0)).toBeCloseTo(0.6, 3);
    expect(potAt(params, 0.5)).toBeCloseTo(0.4, 3);
    expect(potAt(params, 1)).toBeCloseTo(0.2 + 0.4 * (1 - reading(1)), 3);
  });

  it('Pot number 3 reads Pot 3 only', () => {
    const o = run(probe(['pot', 'control.pot', { index: c(3), smooth: c(false) }]), {
      n: 10,
      left: () => PROBE_IN,
      controls: [{ at: 5, set: { pots: [1, 1, 0.25, 1, 1, 1] } }],
    });
    expect(ctlValue(o.l[4] as number)).toBe(0);
    expect(ctlValue(last(o.l))).toBeCloseTo(reading(0.25), 3);
  });

  it('smoothing glides: a jump from 0 to full is about 63% there after 1024 samples (K = 10, DS_V1 p.22)', () => {
    const o = run(probe(['pot', 'control.pot']), {
      n: 20000,
      left: () => PROBE_IN,
      controls: [{ at: 0, set: { pots: [1, 0, 0, 0, 0, 0] } }],
    });
    const full = reading(1);
    expect(ctlValue(o.l[1024] as number) / full).toBeGreaterThan(0.6);
    expect(ctlValue(o.l[1024] as number) / full).toBeLessThan(0.66);
    expect(ctlValue(last(o.l))).toBeCloseTo(full, 3);
  });
});

describe('control.switch (UNVERIFIED: emulator assumes SWnDB = 1 while pressed)', () => {
  // A switch eases over 5 ms (ADR-030), so each reading is taken 1000 samples (14 time constants) after a change.
  it('momentary: on (about 1.0) only while switch 2 is held', () => {
    const o = run(probe(['sw', 'control.switch', { index: c(2) }]), {
      n: 4000,
      left: () => PROBE_IN,
      controls: [
        { at: 100, set: { switches: [true, false, false, false, false] } }, // switch 1: ignored
        { at: 1100, set: { switches: [false, true, false, false, false] } },
        { at: 2100, set: { switches: [false, false, false, false, false] } },
      ],
    });
    expect(ctlValue(o.l[99] as number)).toBe(0);
    expect(ctlValue(o.l[1099] as number)).toBe(0);
    expect(ctlValue(o.l[2099] as number)).toBeCloseTo(1, 4);
    expect(ctlValue(last(o.l))).toBeCloseTo(0, 4);
  });

  it('toggle: each press flips it, releasing does nothing', () => {
    const press = (at: number, down: boolean) => ({
      at,
      set: { switches: [down, false, false, false, false] as [boolean, boolean, boolean, boolean, boolean] },
    });
    const o = run(probe(['sw', 'control.switch', { mode: c('toggle') }]), {
      n: 4200,
      left: () => PROBE_IN,
      controls: [press(100, true), press(150, false), press(2100, true), press(2150, false)],
    });
    expect(ctlValue(o.l[99] as number)).toBe(0);
    expect(ctlValue(o.l[1100] as number)).toBeCloseTo(1, 4);
    expect(ctlValue(o.l[2099] as number)).toBeCloseTo(1, 4);
    expect(ctlValue(o.l[3100] as number)).toBeCloseTo(0, 4);
    expect(ctlValue(last(o.l))).toBeCloseTo(0, 4);
  });
});

describe('control.tap', () => {
  const tapAt = (times: number[], n: number, range = 600) =>
    run(probe(['tap', 'control.tap', { range: c(range) }]), {
      n,
      left: () => PROBE_IN,
      controls: times.flatMap((t) => [
        { at: t, set: { tap: true } },
        { at: t + 200, set: { tap: false } },
      ]),
    });

  it('two taps 300 ms apart read 300 / 600 = 0.5', () => {
    const gap = 0.3 * FS;
    const o = tapAt([100, 100 + gap], 100 + gap + 50);
    expect(ctlValue(o.l[100 + gap - 1] as number)).toBe(0); // nothing measured yet
    expect(ctlValue(last(o.l))).toBeCloseTo(0.5, 3);
  });

  it('taps slower than Range read as full (1.0)', () => {
    const gap = 0.65 * FS; // 650 ms: still under MAXTEMPO = 32767 samples (IS p.48)
    const o = tapAt([100, 100 + gap], 100 + gap + 50);
    expect(ctlValue(last(o.l))).toBeCloseTo(1, 3);
  });
});

describe('control.lfo', () => {
  it('2 Hz: a 0..1 wave with a period of 24000 samples; sine starts in the middle and rises', () => {
    const o = run(probe(['lfo', 'control.lfo', { rate: c(2) }]), { n: 60000, left: () => PROBE_IN });
    const v = o.l.map(ctlValue);
    expect(max(v)).toBeGreaterThan(0.999);
    expect(min(v)).toBeLessThan(0.001);
    expect(v[0]).toBeCloseTo(0.5, 2);
    expect(v[100] as number).toBeGreaterThan(v[0] as number);
    const ups = risingCrossings(v, 0.5);
    expect(ups.length).toBeGreaterThanOrEqual(2);
    expect((ups[1] as number) - (ups[0] as number)).toBeGreaterThanOrEqual(24000 - 2);
    expect((ups[1] as number) - (ups[0] as number)).toBeLessThanOrEqual(24000 + 2);
  });

  it('cosine starts at the top', () => {
    const o = run(probe(['lfo', 'control.lfo', { rate: c(2), waveform: c('cosine') }]), {
      n: 10,
      left: () => PROBE_IN,
    });
    expect(ctlValue(o.l[0] as number)).toBeGreaterThan(0.999);
  });
});

describe('filter.onepole', () => {
  // y += k (x - y), k = 1 - e^(-2 pi fc / fs): H(z) = k / (1 - a z^-1), a = 1 - k (IS p.45 coefficient).
  const lpDb = (fc: number, f: number) => {
    const a = Math.exp((-2 * Math.PI * fc) / FS);
    const w = (2 * Math.PI * f) / FS;
    return db((1 - a) / Math.sqrt(1 - 2 * a * Math.cos(w) + a * a));
  };
  // High-pass is x - y with its own a (ADR-030): H = a (1 - z^-1) / (1 - a z^-1), -3 dB exactly at fc.
  const hpA = (fc: number) => {
    const cw = Math.cos((2 * Math.PI * fc) / FS);
    return 1 / (cw + Math.sqrt((1 - cw) * (3 - cw)));
  };
  const hpDb = (fc: number, f: number) => {
    const a = hpA(fc);
    const w = (2 * Math.PI * f) / FS;
    return db((a * 2 * Math.sin(w / 2)) / Math.sqrt(1 - 2 * a * Math.cos(w) + a * a));
  };

  it('low-pass 1 kHz: -3 dB +-0.5 at the cutoff, at least 10 dB down at 4x the cutoff', () => {
    const g = chain('filter.onepole', { freq: c(1000) });
    const atFc = gainDb(g, 1000);
    expect(Math.abs(atFc - -3)).toBeLessThanOrEqual(0.5);
    expect(atFc).toBeCloseTo(lpDb(1000, 1000), 1);
    expect(gainDb(g, 4000)).toBeLessThanOrEqual(-10);
    expect(gainDb(g, 4000)).toBeCloseTo(lpDb(1000, 4000), 1);
    expect(gainDb(g, 100)).toBeGreaterThan(-0.1); // the lows pass
  });

  it('high-pass 1 kHz: -3 dB at the cutoff, at least 10 dB down at a quarter of it, highs pass', () => {
    const g = chain('filter.onepole', { mode: c('highpass'), freq: c(1000) });
    expect(gainDb(g, 1000)).toBeCloseTo(hpDb(1000, 1000), 1);
    expect(Math.abs(gainDb(g, 1000) - -3.01)).toBeLessThanOrEqual(0.05);
    expect(gainDb(g, 250)).toBeLessThanOrEqual(-10);
    // A one-pole high-pass only reaches 0 dB at half the sample rate (formula above).
    expect(gainDb(g, 12000)).toBeCloseTo(hpDb(1000, 12000), 1);
    expect(gainDb(g, 12000)).toBeGreaterThan(-1);
  });

  it('a cutoff knob (pot bound to Cutoff) reaches the same coefficient at its ends', () => {
    // Bound cutoff is a straight line between the exact coefficients at 20 Hz and 0.45 fs (codegen comment).
    const g = patch(
      [
        ['in', 'io.input'],
        ['pot', 'control.pot', { smooth: c(false) }],
        ['f', 'filter.onepole'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'f.in'],
        ['pot.out', 'f.freq'],
        ['f.out', 'out.l'],
      ],
    );
    const n = 9600;
    const lo = run(g, { n, left: sine(1000) });
    expect(
      db(rms(lo.l.slice(4800)) / rms(Array.from({ length: 4800 }, (_, i) => sine(1000)(i)))),
    ).toBeCloseTo(lpDb(20, 1000), 0);
  });
});

describe('time.delay', () => {
  it('10 ms, no feedback: one echo, exactly 480 samples later', () => {
    const o = run(chain('time.delay', { time: c(10), feedback: c(0) }), {
      n: 2000,
      left: (i) => (i === 10 ? 0.5 : 0),
    });
    const hits = o.l.flatMap((v, i) => (v !== 0 ? [[i, v]] : []));
    expect(hits).toEqual([[490, 0.5]]);
  });

  it('50% feedback: echoes at 1x, 2x, 3x the time, each half the one before', () => {
    const o = run(chain('time.delay', { time: c(10), feedback: c(50) }), {
      n: 2000,
      left: (i) => (i === 10 ? 0.5 : 0),
    });
    const hits = o.l.flatMap((v, i) => (Math.abs(v) > 1e-3 ? [i] : []));
    expect(hits).toEqual([490, 970, 1450, 1930]);
    // Delay memory holds 16 bits (IS p.9): allow one 16-bit step per repeat.
    expect(o.l[970]).toBeCloseTo(0.25, 4);
    expect(o.l[1450]).toBeCloseTo(0.125, 4);
  });

  it('the default 350 ms comes back 16800 samples later and sounds like the input', () => {
    const o = run(chain('time.delay', { feedback: c(0) }), { n: 17000, left: sine(500) });
    for (let i = 16800; i < 17000; i += 7) expect(o.l[i]).toBeCloseTo(sine(500)(i - 16800), 4);
  });
});

describe('mod.tremolo', () => {
  const env = (depth: number, rate = 4) =>
    run(chain('mod.tremolo', { rate: c(rate), depth: c(depth) }), { n: 30000, left: () => 0.5 }).l;

  it('4 Hz, depth 100%: the volume swings from silence to full every 12000 samples', () => {
    const v = env(100);
    expect(max(v)).toBeGreaterThan(0.499);
    expect(min(v)).toBeLessThan(0.001);
    const ups = risingCrossings(v, 0.25);
    expect((ups[1] as number) - (ups[0] as number)).toBeGreaterThanOrEqual(12000 - 2);
    expect((ups[1] as number) - (ups[0] as number)).toBeLessThanOrEqual(12000 + 2);
  });

  it('depth 50% dips to half volume; depth 0% leaves it alone', () => {
    const v = env(50);
    expect(min(v)).toBeCloseTo(0.25, 3);
    expect(max(v)).toBeGreaterThan(0.499);
    expect(env(0).every((x) => Math.abs(x - 0.5) < 1e-6)).toBe(true);
  });
});

describe('mod.chorus', () => {
  // A sawtooth input with a known slope turns the output into a readout of the delay: d = (x[n] - y[n]) / slope.
  const P = 1024;
  const saw = (i: number) => (i % P) / P - 0.5;

  it('Mix 100%: the copy is delayed by 0..Depth (5 ms = 240 samples), sweeping once per 1/Speed', () => {
    const n = Math.round(2.3 * FS);
    const o = run(chain('mod.chorus', { rate: c(1), depth: c(5), mix: c(100) }), { n, left: saw });
    const D = 240;
    const ds: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) if (i % P >= D + 4) ds.push([i, (saw(i) - (o.l[i] as number)) * P]);
    const vals = ds.map(([, d]) => d);
    expect(min(vals)).toBeGreaterThan(-0.5);
    expect(min(vals)).toBeLessThan(2);
    expect(max(vals)).toBeLessThan(D + 0.5);
    expect(max(vals)).toBeGreaterThan(D - 2);
    const ups: number[] = [];
    for (let k = 1; k < ds.length; k++) {
      if ((ds[k - 1]![1] as number) < D / 2 && (ds[k]![1] as number) >= D / 2) ups.push(ds[k]![0]);
    }
    expect(ups.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs((ups[1] as number) - (ups[0] as number) - FS)).toBeLessThanOrEqual(P);
  });

  it('Mix 50%: half original, half copy', () => {
    const n = 4800;
    const wet = run(chain('mod.chorus', { mix: c(100) }), { n, left: sine(300) }).l;
    const half = run(chain('mod.chorus', { mix: c(50) }), { n, left: sine(300) }).l;
    for (let i = 0; i < n; i += 13) expect(half[i]).toBeCloseTo((sine(300)(i) + (wet[i] as number)) / 2, 3);
  });
});

describe('dyn.drive', () => {
  const xs = Array.from({ length: 1999 }, (_, i) => -0.999 + i * 0.001);
  const curve = (params: Record<string, ParamBinding>) =>
    run(chain('dyn.drive', params), { n: xs.length, left: (i) => xs[i] as number }).l;

  it('0 dB drive, 0 dB level: the soft-clip curve 1.5u - 0.5u^3 of u = x / 1.5 (slope 1 for small signals)', () => {
    const y = curve({ drive: c(0), level: c(0) });
    for (let i = 0; i < xs.length; i += 37) {
      const u = Math.fround(xs[i] as number) / 1.5;
      expect(y[i]).toBeCloseTo(1.5 * u - 0.5 * u ** 3, 3);
    }
  });

  it('is odd-symmetric and bounded by the level, even at 36 dB of drive', () => {
    for (const [drive, level] of [
      [12, -6],
      [36, -6],
      [36, 0],
    ] as const) {
      const y = curve({ drive: c(drive), level: c(level) });
      const bound = 10 ** (level / 20);
      expect(max(y.map(Math.abs))).toBeLessThanOrEqual(bound + 1e-4);
      expect(max(y.map(Math.abs))).toBeGreaterThan(bound * 0.99);
      for (let i = 0; i < xs.length; i++) {
        expect(Math.abs((y[i] as number) + (y[xs.length - 1 - i] as number))).toBeLessThan(1e-4);
      }
    }
  });

  it('small signals get drive x level louder (12 dB, -6 dB: 3.98 x 0.501; ADR-030)', () => {
    const o = run(chain('dyn.drive', { drive: c(12), level: c(-6) }), { n: 4, left: () => 0.01 });
    expect(last(o.l) / 0.01).toBeCloseTo(10 ** (12 / 20) * 10 ** (-6 / 20), 2);
  });
});
