/**
 * Steve's phaser + square tremolo pedal: the 8-stage phaser, the phaser's Speed range (Normal x1 / Fast x4), the
 * tremolo's Square shape, and the whole patch as one program. Real lower -> compile -> assemble -> emulator.
 * Numbers are logged for the report and BINDABILITY.md.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { compile } from '@fxstudio/fxcore-core';
import { lower } from '../../src/index.ts';
import { build, c, chain, db, FS, patch, rms, run, sine, type RunOpts } from './harness.ts';
import { atPot, chainOf, maxAbsDiff, onPot, onSwitch, pots, switches } from './bindable-harness.ts';
import { SQUARE_EDGE_MS } from '../../../blocks/src/mod-tremolo/codegen.ts';

const log = (s: string) => console.log(s);
type Controls = RunOpts['controls'];

/** Pots and switches from sample 0 in one control state. */
const panel = (ps: number[], sw: boolean[]): Controls => [...(pots(...ps) ?? []), ...(switches(...sw) ?? [])];

/**
 * The phaser's sweep rate in Hz: the output envelope (RMS over whole periods of a 1 kHz tone) repeats once per
 * LFO cycle. The first autocorrelation peak gives a rough period, then the peak nearest the largest multiple
 * that fits in the run gives it to a fraction of a sample per cycle.
 */
function sweepHz(out: number[], skip: number, minT: number, maxT: number): number {
  const W = 48; // one period of 1 kHz at 48 kHz
  const env: number[] = [];
  for (let i = skip; i + W <= out.length; i += W) env.push(rms(out.slice(i, i + W)));
  const m = env.reduce((a, b) => a + b, 0) / env.length;
  const e = env.map((x) => x - m);
  const ac = (lag: number) => {
    let s = 0;
    for (let i = 0; i + lag < e.length; i++) s += e[i]! * e[i + lag]!;
    return s / (e.length - lag);
  };
  const peakNear = (lo: number, hi: number) => {
    let best = lo;
    for (let l = lo; l <= hi; l++) if (ac(l) > ac(best)) best = l;
    const y0 = ac(best - 1);
    const y1 = ac(best);
    const y2 = ac(best + 1);
    return best + (y0 - y2) / (2 * (y0 - 2 * y1 + y2));
  };
  const lo = Math.max(2, Math.floor((minT * FS) / W));
  const hi = Math.ceil((maxT * FS) / W);
  const vals = Array.from({ length: hi - lo + 1 }, (_, i) => ac(lo + i));
  const top = Math.max(...vals);
  let first = lo;
  while (first < hi && !(ac(first) >= 0.8 * top && ac(first) >= ac(first - 1) && ac(first) >= ac(first + 1)))
    first++;
  const t0 = peakNear(first - 2, first + 2);
  const k = Math.max(1, Math.floor(e.length / 2 / t0));
  const tk = peakNear(Math.round(k * t0) - 3, Math.round(k * t0) + 3) / k;
  return FS / (tk * W);
}

describe('mod.phaser: 8 stages', () => {
  // Frozen sweep: Depth 0 holds every stage at the middle coefficient; no feedback, Mix 50%. The phaser is then a
  // fixed filter, so its impulse response gives the exact frequency response.
  const aOf = (hz: number) => {
    const t = Math.tan((Math.PI * hz) / FS);
    return (t - 1) / (t + 1);
  };
  const aMid = (aOf(150) + aOf(2500)) / 2;
  const tMid = (1 + aMid) / (1 - aMid);
  /** Where one stage shifts the phase by `deg` degrees. 8 stages notch where each shifts 22.5, 67.5, 112.5, 157.5. */
  const fAt = (deg: number) => (FS / Math.PI) * Math.atan(tMid * Math.tan(((deg / 2) * Math.PI) / 180));

  const response = (h: number[], hz: number) => {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * hz) / FS;
    for (let n = 0; n < h.length; n++) {
      re += h[n]! * Math.cos(w * n);
      im -= h[n]! * Math.sin(w * n);
    }
    return db(Math.hypot(re, im));
  };

  it('frozen sweep: four notches, where four stage pairs each turn the sound upside down', () => {
    const A = 0.25;
    const n = 16384;
    const h = run(
      chain('mod.phaser', { rate: c(0.05), depth: c(0), feedback: c(0), mix: c(50), stages: c('8') }),
      {
        n,
        left: (i) => (i === 0 ? A : 0),
      },
    ).l.map((x) => x / A);
    // Local minima on a fine log grid, refined by golden-section search.
    const grid = Array.from({ length: 3000 }, (_, i) => 30 * Math.pow(20000 / 30, i / 2999));
    const g = grid.map((f) => response(h, f));
    const notches: Array<{ hz: number; depth: number }> = [];
    for (let i = 1; i < grid.length - 1; i++) {
      if (g[i]! < g[i - 1]! && g[i]! <= g[i + 1]! && g[i]! < -20) {
        let a = grid[i - 1]!;
        let b = grid[i + 1]!;
        for (let k = 0; k < 60; k++) {
          const m1 = b - (b - a) * 0.618;
          const m2 = a + (b - a) * 0.618;
          if (response(h, m1) < response(h, m2)) b = m2;
          else a = m1;
        }
        notches.push({ hz: (a + b) / 2, depth: response(h, (a + b) / 2) });
      }
    }
    const expected = [22.5, 67.5, 112.5, 157.5].map(fAt);
    log(
      `mod.phaser 8 stages, sweep frozen at the middle: notches ${notches
        .map(
          (x, i) => `${x.hz.toFixed(1)} Hz (${x.depth.toFixed(1)} dB; theory ${expected[i]?.toFixed(1)} Hz)`,
        )
        .join(', ')}`,
    );
    expect(notches).toHaveLength(4);
    notches.forEach((x, i) => {
      expect(Math.abs(x.hz / expected[i]! - 1)).toBeLessThan(0.005);
      expect(x.depth).toBeLessThan(-30);
    });
    // Between the notches the level comes back up to the dry level (all-pass + dry, in phase): 0 dB.
    expect(response(h, Math.sqrt(expected[1]! * expected[2]!))).toBeGreaterThan(-6);
  });

  it('8 stages swing further than 6 (they really differ)', () => {
    const others = { rate: c(0.5), depth: c(80), feedback: c(50), mix: c(50) };
    const input = sine(440, 0.3);
    const six = run(chain('mod.phaser', { ...others, stages: c('6') }), { n: 9600, left: input }).l;
    const eight = run(chain('mod.phaser', { ...others, stages: c('8') }), { n: 9600, left: input }).l;
    expect(maxAbsDiff(six, eight)).toBeGreaterThan(0.05);
  });

  describe('Stages on a control', () => {
    const others = { rate: c(0.5), depth: c(80), feedback: c(50), mix: c(50) };
    const input = sine(440, 0.3);
    const out = (params: Record<string, ParamBinding>, controls = pots()) =>
      run(chainOf('mod.phaser', params), { n: 9600, left: input, controls }).l;
    it('a pot in quarters gives 2, 4, 6 and 8 stages, bit-exact against the fixed counts', () => {
      ['2', '4', '6', '8'].forEach((n, i) => {
        const p = (i + 0.5) / 4;
        const bound = out({ ...others, stages: onPot(0, 0, 3) }, pots(p));
        const fixed = out({ ...others, stages: c(n) });
        expect(maxAbsDiff(bound, fixed), `pot ${p} -> ${n} stages`).toBe(0);
      });
    });
    it('a switch picks 4 (off) or 8 (on), the same sound', () => {
      for (const [on, n] of [
        [false, '4'],
        [true, '8'],
      ] as const) {
        const bound = out({ ...others, stages: onSwitch(0, 1, 3) }, switches(on));
        // ADR-030: a choice on a switch passes through a fade gain of full scale (1 - 2^-31), a few 1e-8 off.
        expect(maxAbsDiff(bound, out({ ...others, stages: c(n) })), `${n} stages`).toBeLessThan(1e-7);
      }
    });
  });
});

describe('mod.phaser: Speed and Speed range', () => {
  const base = { depth: c(100), feedback: c(0), mix: c(50), stages: c('2') };
  const N = FS * 10;
  const tone = sine(1000, 0.3);
  const hz = (params: Record<string, ParamBinding>, controls: Controls, minT: number, maxT: number) =>
    sweepHz(
      run(chainOf('mod.phaser', { ...base, ...params }), { n: N, left: tone, controls }).l,
      FS / 2,
      minT,
      maxT,
    );

  it('Speed 0.5 Hz: Normal sweeps at 0.5 Hz, Fast at 2 Hz', () => {
    const normal = hz({ rate: c(0.5) }, pots(), 1, 3);
    const fast = hz({ rate: c(0.5), range: c('fast') }, pots(), 0.25, 0.75);
    log(`mod.phaser Speed 0.5 Hz: Normal ${normal.toFixed(4)} Hz, Fast ${fast.toFixed(4)} Hz`);
    expect(normal).toBeCloseTo(0.5, 2);
    expect(fast).toBeCloseTo(2, 2);
  });

  it('Speed 5 Hz Fast reaches 20 Hz, the top of the LFO design range (DS_V1 p.13-14)', () => {
    const fast = hz({ rate: c(5), range: c('fast') }, pots(), 0.03, 0.08);
    log(`mod.phaser Speed 5 Hz Fast: ${fast.toFixed(3)} Hz`);
    expect(fast).toBeCloseTo(20, 1);
  });

  it('Speed on a pot follows 0.05..5 Hz (it used to run 4x fast), Fast on a switch makes it 4x', () => {
    const rows: string[] = [];
    for (const p of [0.0915, 0.4, 1]) {
      const want = atPot(0.05, 5, p);
      const normal = hz(
        { rate: onPot(0, 0.05, 5), range: onSwitch(1, 0, 1) },
        panel([p], [false, false]),
        0.5 / want,
        1.6 / want,
      );
      const fast = hz(
        { rate: onPot(0, 0.05, 5), range: onSwitch(1, 0, 1) },
        panel([p], [false, true]),
        0.125 / want,
        0.4 / want,
      );
      rows.push(
        `pot ${p}: want ${want.toFixed(4)} Hz, Normal ${normal.toFixed(4)} Hz, Fast ${fast.toFixed(4)} Hz`,
      );
      expect(Math.abs(normal / want - 1), `pot ${p} normal`).toBeLessThan(0.002);
      expect(Math.abs(fast / (4 * want) - 1), `pot ${p} fast`).toBeLessThan(0.002);
    }
    log(`mod.phaser Speed on Pot 1, Speed range on Switch 2: ${rows.join('; ')}`);
  }, 30_000); // several seconds of emulated audio; the macOS CI runner took 5.9 s (2026-12-10)

  it('Speed range on a switch is bit-exact against the fixed range, with Speed fixed or on a pot', () => {
    const n = 9600;
    // Speed fixed, range on Fast from power-up: the LFO's first step is the Normal one (its preset), so the
    // sweep is a few millionths of a cycle behind the fixed Fast range. Same rate, inaudible.
    {
      const ctl = panel([0], [true]);
      const bound = run(chainOf('mod.phaser', { ...base, rate: c(0.5), range: onSwitch(0, 0, 1) }), {
        n,
        left: tone,
        controls: ctl,
      }).l;
      const fixed = run(chainOf('mod.phaser', { ...base, rate: c(0.5), range: c('fast') }), {
        n,
        left: tone,
        controls: ctl,
      }).l;
      log(
        `mod.phaser Speed 0.5 Hz, range on a switch, on from power-up vs fixed Fast: max diff ${maxAbsDiff(bound, fixed).toExponential(2)}`,
      );
      expect(maxAbsDiff(bound, fixed)).toBeLessThan(1e-3);
    }
    for (const rate of [c(0.5), onPot(0, 0.05, 5)]) {
      for (const [on, v] of [
        [false, 'normal'],
        [true, 'fast'],
      ] as const) {
        if (rate.kind === 'const' && on) continue; // above
        const ctl = panel([0.3], [on]);
        const bound = run(chainOf('mod.phaser', { ...base, rate, range: onSwitch(0, 0, 1) }), {
          n,
          left: tone,
          controls: ctl,
        }).l;
        const fixed = run(chainOf('mod.phaser', { ...base, rate, range: c(v) }), {
          n,
          left: tone,
          controls: ctl,
        }).l;
        expect(maxAbsDiff(bound, fixed), `${rate.kind} ${v}`).toBe(0);
      }
    }
  });
});

describe('mod.flanger: Speed on a pot follows 0.05..5 Hz (it used to run 4x fast, then 2.1% slow)', () => {
  it('pot 0.4 gives the 2.03 Hz it says (setupLfo scales the coefficient up by 2^k, then SRA k)', () => {
    const p = 0.4;
    const want = atPot(0.05, 5, p);
    const out = run(
      chainOf('mod.flanger', { rate: onPot(0, 0.05, 5), depth: c(3), feedback: c(0), mix: c(50) }),
      { n: FS * 6, left: sine(1000, 0.3), controls: pots(p) },
    ).l;
    const got = sweepHz(out, FS / 2, 0.7 / want, 1.6 / want);
    log(
      `mod.flanger Speed on Pot 1 at ${p}: ${got.toFixed(4)} Hz (setting ${atPot(0.05, 5, p).toFixed(4)} Hz)`,
    );
    expect(Math.abs(got / want - 1)).toBeLessThan(0.001);
  });
});

describe('mod.tremolo: Square shape', () => {
  const dc = () => 0.5;
  /** Output for a steady 0.5 input: 0.5 * the gain. */
  const env = (params: Record<string, ParamBinding>, n: number, controls: Controls = pots()) =>
    run(chainOf('mod.tremolo', { shape: c('square'), ...params }), { n, left: dc, controls }).l;

  /**
   * The square's volume eases over SQUARE_EDGE_MS (2 ms, 10-90 %) at each edge (ADR-028), so the off half is no
   * longer a run of exact zeros: it starts and ends with a ramp. Its level is read in the settled middle: the middle
   * half of each run below `level`, leaving out a run cut by either end of the recording.
   */
  const runs = (v: number[], below: boolean, level: number): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    let start = -1;
    for (let i = 0; i <= v.length; i++) {
      const inside = i < v.length && (below ? v[i]! < level : v[i]! >= level);
      if (inside && start < 0) start = i;
      if (!inside && start >= 0) {
        if (start > 0 && i < v.length) out.push([start, i]);
        start = -1;
      }
    }
    return out;
  };
  const middles = (v: number[], below: boolean, level: number): number[] =>
    runs(v, below, level).flatMap(([a, b]) =>
      v.slice(a + Math.floor((b - a) / 4), b - Math.floor((b - a) / 4)),
    );
  /** Loudest settled off-half sample, in dB against the 0.5 input (-Infinity for exact zeros). */
  const offDb = (v: number[], level = 0.25): number => {
    const m = Math.max(...middles(v, true, level).map(Math.abs));
    return m === 0 ? -Infinity : db(m / 0.5);
  };

  /**
   * Rate from the on -> off edges and the duty cycle (share of samples at or above half level). Both edges are
   * the same eased curve, mirrored, so both cross half level the same ~1 ms after the LFO's sign changes: measured
   * there, the duty cycle is not biased by the ramps (a threshold near full level would count each ramp as off).
   */
  const measure = (v: number[], level = 0.25) => {
    const full = v.map((x) => x >= level);
    const falls: number[] = [];
    for (let i = 1; i < v.length; i++) if (full[i - 1] && !full[i]) falls.push(i);
    const span = falls[falls.length - 1]! - falls[0]!;
    const onShare = full.slice(falls[0], falls[falls.length - 1]).filter(Boolean).length / span;
    return { hz: ((falls.length - 1) * FS) / span, onShare };
  };

  /** 10-90 % time in ms of the first falling and the first rising edge between levels `hi` and `lo`. */
  const edgesMs = (v: number[], hi: number, lo: number): [number, number] => {
    const cross = (from: number, level: number, down: boolean) => {
      for (let i = from; i < v.length; i++) if (down ? v[i]! <= level : v[i]! >= level) return i;
      return Infinity;
    };
    const [a] = runs(v, true, (hi + lo) / 2)[0]!;
    const fallFrom = a - 480;
    const fall = cross(fallFrom, lo + 0.1 * (hi - lo), true) - cross(fallFrom, hi - 0.1 * (hi - lo), true);
    const riseFrom = cross(a, lo + 0.01 * (hi - lo), true);
    const rise = cross(riseFrom, hi - 0.1 * (hi - lo), false) - cross(riseFrom, lo + 0.1 * (hi - lo), false);
    return [(fall / FS) * 1000, (rise / FS) * 1000];
  };

  it('100%: the settled off half is below -150 dB and the on half is exactly full', () => {
    const v = env({ rate: c(5), depth: c(100) }, FS);
    const on = [...new Set(middles(v, false, 0.25))];
    log(
      `mod.tremolo square 100%: settled off half ${offDb(v).toFixed(1)} dB; on half levels ${on.join(', ')}`,
    );
    expect(offDb(v)).toBeLessThan(-150);
    expect(on).toEqual([0.5]);
    expect(v.filter((x) => x < 0)).toEqual([]); // never inverted
  });

  it(`each edge takes about ${SQUARE_EDGE_MS} ms (10-90 %), down and up`, () => {
    const v = env({ rate: c(5), depth: c(100) }, FS);
    const [fall, rise] = edgesMs(v, 0.5, 0);
    log(`mod.tremolo square 100%: edge 10-90 % ${fall.toFixed(3)} ms down, ${rise.toFixed(3)} ms up`);
    for (const t of [fall, rise]) expect(Math.abs(t - SQUARE_EDGE_MS)).toBeLessThan(0.1);
  });

  it('rate and duty cycle at 2, 5 and 10 Hz', () => {
    const rows: string[] = [];
    for (const f of [2, 5, 10]) {
      const m = measure(env({ rate: c(f), depth: c(100) }, FS * 4));
      rows.push(`${f} Hz -> ${m.hz.toFixed(4)} Hz, on ${(m.onShare * 100).toFixed(2)}%`);
      expect(Math.abs(m.hz / f - 1)).toBeLessThan(0.001);
      expect(Math.abs(m.onShare - 0.5)).toBeLessThan(0.002);
    }
    log(`mod.tremolo square: ${rows.join('; ')}`);
  });

  it('depth 50% drops the off half to half level; 100% to silence', () => {
    // 50% as an exact bit pattern preset: the off level is 0.5 * (1 - 0.5), to a few dozen 2^-31.
    const v = env({ rate: c(5), depth: c(50) }, FS);
    const off = middles(v, true, 0.375);
    const on = [...new Set(middles(v, false, 0.375))];
    log(
      `mod.tremolo square 50%: settled off level ${Math.min(...off)}..${Math.max(...off)}; on ${on.join(', ')}`,
    );
    for (const x of off) expect(x).toBeCloseTo(0.25, 6);
    expect(on).toEqual([0.5]);
    expect(offDb(env({ rate: c(5), depth: c(100) }, FS))).toBeLessThan(-150);
  });

  it('Speed and Depth on pots work with Square (the top of the Depth pot settles below -150 dB)', () => {
    // A bound Speed used to be 0.9% slow (the 20 Hz LFO coefficient alone is 85.8 S.15 steps, truncated to 85);
    // setupLfo now scales it up by 2^k first (speed-accuracy.test.ts).
    const want = atPot(0.05, 20, 0.25);
    const v = env({ rate: onPot(0, 0.05, 20), depth: onPot(1, 0, 100) }, FS * 4, pots(0.25, 1));
    const m = measure(v);
    const off = offDb(v);
    log(
      `mod.tremolo square, Speed on a pot (${want.toFixed(3)} Hz): ${m.hz.toFixed(3)} Hz, on ${(m.onShare * 100).toFixed(2)}%; ` +
        `Depth pot at the top: settled off half ${off.toFixed(1)} dB`,
    );
    expect(Math.abs(m.hz / want - 1)).toBeLessThan(0.001);
    expect(off).toBeLessThan(-150);
    const half = env({ rate: c(5), depth: onPot(1, 0, 100) }, FS, pots(0, 0.5));
    const low = Math.min(...half);
    log(`mod.tremolo square, Depth pot at 0.5: off level ${(low / 0.5).toFixed(4)} of full`);
    expect(low / 0.5).toBeCloseTo(1 - atPot(0, 100, 0.5) / 100, 3);
  });

  it('Depth at full on any control (pot top, switch, wire, LFO peak) settles below -150 dB, never inverted', () => {
    // Before ADR-028 the off half was exactly 0 here (in - in). The eased gain now stops a few dozen 2^-31 short
    // of full (the multiplies keep the 32 MSBs), which leaves the input times about 3e-8: still far below hearing.
    const dc = () => 0.5;
    const swPatch = patch(
      [
        ['in', 'io.input'],
        ['sw', 'control.switch', { index: c(1) }],
        ['b', 'mod.tremolo', { rate: c(5), shape: c('square') }],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['sw.out', 'b.depth'],
        ['b.out', 'out.l'],
      ],
    );
    const lfoDepth: ParamBinding = {
      kind: 'lfo',
      shape: 'sine',
      rateHz: 0.7,
      min: 0,
      max: 100,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    };
    const cases: Array<[string, PatchGraph, Controls]> = [
      [
        'pot at the top',
        chainOf('mod.tremolo', { rate: c(5), shape: c('square'), depth: onPot(1, 0, 100) }),
        pots(0, 1),
      ],
      [
        'switch on (0 / 100%)',
        chainOf('mod.tremolo', { rate: c(5), shape: c('square'), depth: onSwitch(0, 0, 100) }),
        switches(true),
      ],
      ['wire from a switch block, on', swPatch, switches(true)],
      ['LFO 0..100%', chainOf('mod.tremolo', { rate: c(5), shape: c('square'), depth: lfoDepth }), []],
    ];
    for (const [name, g, controls] of cases) {
      const v = run(g, { n: FS * 2, left: dc, controls }).l;
      const neg = v.filter((x) => x < 0).length;
      // For the LFO, the quietest settled off-half sample (the LFO's peak); for the others, the loudest.
      const off = middles(v, true, 0.25).map(Math.abs);
      const level = name === 'LFO 0..100%' ? Math.min(...off) : Math.max(...off);
      const dB = level === 0 ? -Infinity : db(level / 0.5);
      log(`mod.tremolo square, Depth ${name}: ${neg} inverted samples; settled off half ${dB.toFixed(1)} dB`);
      expect(neg, name).toBe(0);
      expect(dB, name).toBeLessThan(-150);
      if (name !== 'LFO 0..100%') expect([...new Set(middles(v, false, 0.25))], name).toEqual([0.5]);
    }
  });

  it('Shape on a switch sounds the same as the fixed shape', () => {
    const input = sine(220, 0.4);
    for (const depth of [c(100), c(60), onPot(1, 0, 100)]) {
      for (const [on, v] of [
        [false, 'sine'],
        [true, 'square'],
      ] as const) {
        const ctl = panel([0, 0.7], [on]);
        const params = { rate: c(5), depth };
        const bound = run(chainOf('mod.tremolo', { ...params, shape: onSwitch(0, 0, 1) }), {
          n: 9600,
          left: input,
          controls: ctl,
        }).l;
        const fixed = run(chainOf('mod.tremolo', { ...params, shape: c(v) }), {
          n: 9600,
          left: input,
          controls: ctl,
        }).l;
        // ADR-030: a choice on a switch passes through a fade gain of full scale (1 - 2^-31), a few 1e-8 off.
        expect(maxAbsDiff(bound, fixed), `${depth.kind} ${v}`).toBeLessThan(1e-7);
      }
    }
  });

  it('no clicks: an edge on a held note bends the wave no more than about 2.5x the note itself does', () => {
    // A sustained note at -6 dBFS. The largest second difference (x[n] - 2 x[n-1] + x[n-2]) of the output is
    // compared with the note's own. Before ADR-028 the gain switched within one sample and the output jumped by
    // whatever the note was at that instant (up to 0.5, over 1000x the note's own second difference at 233 Hz).
    // The two-stage 2 ms ease leaves the edges smooth. Speeds 5 and 7.3 Hz put the edges at different points of
    // the wave. Lower notes bend less by themselves, so the same edge counts for more there (logged, not asserted).
    const rows: string[] = [];
    const ratio = (hz: number, rate: number) => {
      const input = sine(hz, 0.5);
      const n = FS * 2;
      const y = run(chainOf('mod.tremolo', { rate: c(rate), depth: c(100), shape: c('square') }), {
        n,
        left: input,
      }).l;
      const d2 = (f: (i: number) => number) => {
        let m = 0;
        for (let i = 2; i < n; i++) m = Math.max(m, Math.abs(f(i) - 2 * f(i - 1) + f(i - 2)));
        return m;
      };
      const r = d2((i) => y[i]!) / d2(input);
      rows.push(`${hz} Hz note, ${rate} Hz: ${r.toFixed(2)}x`);
      return r;
    };
    for (const rate of [5, 7.3]) {
      expect(ratio(233, rate)).toBeLessThan(2.5);
      expect(ratio(440, rate)).toBeLessThan(2.5);
      ratio(82.4, rate);
    }
    log(`mod.tremolo square 100%, largest second difference against the note's: ${rows.join('; ')}`);
  });
});

describe("Steve's pedal: phaser -> square tremolo, tremolo on a switch", () => {
  /**
   * Input -> Phaser (Speed Pot 1, Depth Pot 2, Feedback Pot 5, Stages Switch 3: off 4 / on 8, Speed range
   * Switch 2) -> Mixer Dry and Tremolo (Square, Speed Pot 3, Depth Pot 4) -> Mixer Wet; Mix on Switch 1 (off 0%,
   * on 100%); Mixer -> Output L and R.
   */
  const pedal = (): PatchGraph =>
    patch(
      [
        ['in', 'io.input'],
        [
          'ph',
          'mod.phaser',
          {
            rate: onPot(0, 0.05, 5),
            depth: onPot(1, 0, 100),
            feedback: onPot(4, 0, 80),
            stages: onSwitch(2, 1, 3),
            range: onSwitch(1, 0, 1),
          },
        ],
        ['tr', 'mod.tremolo', { shape: c('square'), rate: onPot(2, 0.05, 20), depth: onPot(3, 0, 100) }],
        ['mx', 'util.mixer', { mix: onSwitch(0, 0, 100) }],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'ph.in'],
        ['ph.out', 'mx.dry'],
        ['ph.out', 'tr.in'],
        ['tr.out', 'mx.wet'],
        ['mx.out', 'out.l'],
        ['mx.out', 'out.r'],
      ],
    );

  it('compiles within the chip limits', () => {
    const g = pedal();
    const lowered = lower(g, BLOCKS);
    expect(lowered.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const r = compile(lowered.ir);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const { used, available } = r.report;
    const kinds = ['instructions', 'coreRegs', 'mregs', 'sineLfos', 'rampLfos', 'delayWords'] as const;
    log(`Steve's pedal resources: ${kinds.map((k) => `${k} ${used[k]}/${available[k]}`).join(', ')}`);
    log(
      `Steve's pedal by node: ${Object.entries(r.report.byNode)
        .map(([n, u]) => `${n} ${u.instructions ?? 0} instr / ${u.coreRegs ?? 0} regs`)
        .join(', ')}; warnings: ${r.diagnostics.map((d) => d.code).join(', ') || 'none'}`,
    );
    for (const k of kinds) expect(used[k]).toBeLessThanOrEqual(available[k]);
    build(g); // assembles
  });

  it('levels: tremolo off / on, 8 stages, Fast range', () => {
    // A chord-like test signal: three tones at -16 dBFS each.
    const input = (i: number) => sine(196, 0.16)(i) + sine(247, 0.16)(i) + sine(294, 0.16)(i);
    const n = FS * 2;
    const inRms = rms(Array.from({ length: n }, (_, i) => input(i)));
    // Pot 1 0.1 (0.55 Hz), Pot 2 1 (full depth), Pot 3 at 5 Hz, Pot 4 1 (100%), Pot 5 0.4 (32% feedback).
    const p3 = (5 - 0.05) / (20 - 0.05);
    const ps = [0.1, 1, p3, 1, 0.4];
    const cases: Array<[string, boolean[]]> = [
      ['trem off (4 stages, Normal)', [false, false, false]],
      ['trem on (square, 5 Hz, 100%)', [true, false, false]],
      ['8 stages, trem off', [false, false, true]],
      ['Fast range, trem off', [false, true, false]],
      ['8 stages + Fast + trem on', [true, true, true]],
    ];
    const rows: string[] = [];
    for (const [name, sw] of cases) {
      const { l, r } = run(pedal(), { n, left: input, controls: panel(ps, sw) });
      const tail = l.slice(FS / 2);
      const peak = Math.max(...tail.map(Math.abs));
      rows.push(
        `${name}: RMS ${db(rms(tail) / inRms).toFixed(1)} dB vs input, peak ${db(peak).toFixed(1)} dBFS, L=R ${maxAbsDiff(l, r) === 0}`,
      );
      expect(maxAbsDiff(l, r)).toBe(0);
      expect(peak).toBeLessThan(1);
    }
    log(`Steve's pedal levels (input RMS ${db(inRms).toFixed(1)} dBFS): ${rows.join('; ')}`);
  });
});
