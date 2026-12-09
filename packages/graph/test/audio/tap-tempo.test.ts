/**
 * What tap tempo means for a setting (ADR-023; Steve: "Make tap work correctly. Goes fast as you tap faster."):
 * - a rate (Hz) makes one cycle per tap, 1/P, clamped to the setting's range: tap faster and it speeds up;
 * - a time (ms) is exactly P, the time between the last two taps, clamped to the setting's range;
 * - an LED blinking with the tap tempo blinks once per tap;
 * on every path that turns taps into a setting: a Tap binding (sugar), a Tap Tempo block wired into the setting,
 * and the LED's own tap mode. Real lower -> compile -> assemble -> emulator, at 48 and 32 kHz. The emulator counts
 * TAPTEMPO as IS v1.2 p.48 describes and has no debounce; hardware parity is UNVERIFIED.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { MAXTEMPO_PRESET_SYM } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { compile, createEmulator, runProgram, toolchain } from '@fxstudio/fxcore-core';
import { lower } from '../../src/index.ts';
import { atRate, build, c, IDLE, patch, run } from './harness.ts';
import { chainOf } from './bindable-harness.ts';
import { lfoHz, tone, type Track } from './lfo-measure.ts';

const log = (s: string) => console.log(s);
const RATES = [48000, 32000] as const;
type Controls = Array<{ at: number; set: Partial<ControlState> }>;

/** Two taps (100-sample presses) `ms` apart, the first at sample `first`. Returns the controls and the second tap. */
function twoTaps(fs: number, ms: number, first = 100): { controls: Controls; second: number } {
  const p = Math.round((ms * fs) / 1000);
  return {
    controls: [
      { at: first, set: { tap: true } },
      { at: first + 100, set: { tap: false } },
      { at: first + p, set: { tap: true } },
      { at: first + p + 100, set: { tap: false } },
    ],
    second: first + p,
  };
}

const onTap = (min: number, max: number, curve: 'linear' | 'log' = 'linear'): ParamBinding => ({
  kind: 'tap',
  min,
  max,
  curve,
  smoothingMs: 0,
  invert: false,
});

/** The LFO rate after two taps `ms` apart. */
function rateAfterTaps(g: PatchGraph, fs: number, ms: number | null, track: Track, expectHz: number): number {
  const t = ms === null ? { controls: [], second: 0 } : twoTaps(fs, ms);
  const skip = t.second + Math.round(fs / 4);
  const n = skip + Math.round(fs * Math.max(3, 4 / expectHz));
  const out = run(atRate(g, fs), { n, left: tone(fs), controls: t.controls }).l;
  return lfoHz(out, fs, skip, track);
}

interface SpeedCase {
  name: string;
  track: Track;
  graph: (rate: ParamBinding) => PatchGraph;
}

const SPEEDS: SpeedCase[] = [
  { name: 'mod.tremolo', track: 'level', graph: (rate) => chainOf('mod.tremolo', { rate, depth: c(50) }) },
  {
    name: 'control.lfo (-> Gain)',
    track: 'level',
    graph: (rate) =>
      patch(
        [
          ['in', 'io.input'],
          ['lfo', 'control.lfo', { rate }],
          ['g', 'util.gain'],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'g.in'],
          ['lfo.out', 'g.amount'],
          ['g.out', 'out.l'],
        ],
      ),
  },
  { name: 'mod.vibrato', track: 'phase', graph: (rate) => chainOf('mod.vibrato', { rate, depth: c(1) }) },
  {
    name: 'mod.chorus',
    track: 'phase',
    graph: (rate) => chainOf('mod.chorus', { rate, depth: c(2), mix: c(100) }),
  },
  {
    name: 'mod.flanger',
    track: 'phase',
    graph: (rate) => chainOf('mod.flanger', { rate, depth: c(1), feedback: c(0), mix: c(100) }),
  },
  {
    name: 'mod.phaser',
    track: 'phase',
    graph: (rate) => chainOf('mod.phaser', { rate, feedback: c(0), mix: c(100) }),
  },
];

const TOP: Record<string, number> = { 'mod.flanger': 5, 'mod.phaser': 5 };

describe('(a) a Speed on a Tap binding: one cycle per tap, faster taps are faster', () => {
  for (const fs of RATES) {
    for (const k of SPEEDS) {
      it(`${k.name} at ${fs / 1000} kHz: taps 1000 / 500 / 250 ms apart give 1 / 2 / 4 Hz`, () => {
        const top = TOP[k.name] ?? 20;
        const rows: string[] = [];
        const got: number[] = [];
        for (const ms of [1000, 500, 250]) {
          // 'log' is the app's default curve for a Speed; a tap binding ignores the curve (the rate is 1/P).
          const hz = rateAfterTaps(k.graph(onTap(0.05, top, 'log')), fs, ms, k.track, 1000 / ms);
          rows.push(`${ms} ms -> ${hz.toFixed(4)} Hz`);
          got.push(hz);
          expect(Math.abs(hz / (1000 / ms) - 1), `${k.name} ${ms} ms: ${hz}`).toBeLessThan(0.001);
        }
        expect(got[1]! > got[0]! && got[2]! > got[1]!).toBe(true);
        log(`TAP SPEED (binding) ${k.name} @ ${fs / 1000} kHz: ${rows.join('; ')}`);
      }, 60000);
    }
  }

  for (const fs of RATES) {
    it(`mod.tremolo at ${fs / 1000} kHz: taps 2 s apart give 0.5 Hz; the range's ends hold (1..3 Hz)`, () => {
      const tremolo = SPEEDS[0]!;
      const rows: string[] = [];
      const check = (b: ParamBinding, ms: number | null, want: number, tol: number) => {
        const hz = rateAfterTaps(tremolo.graph(b), fs, ms, 'level', want);
        rows.push(
          `${b.kind === 'tap' ? `${b.min}..${b.max} Hz` : ''}, taps ${ms ?? 'none'} -> ${hz.toFixed(4)} Hz`,
        );
        expect(Math.abs(hz / want - 1), `${ms}: ${hz} vs ${want}`).toBeLessThan(tol);
      };
      check(onTap(0.05, 20), 2000, 0.5, 0.001);
      check(onTap(0.05, 20), 125, 8, 0.001);
      // Clamped to the binding's range: taps 2 s apart stop at 1 Hz, 250 ms apart at 3 Hz; before any taps the
      // setting sits at its slowest. The clamp points are on the S.15 grid in the log domain (0.07% at most).
      check(onTap(1, 3), 2000, 1, 0.001);
      check(onTap(1, 3), 250, 3, 0.001);
      check(onTap(1, 3), 500, 2, 0.001);
      check(onTap(1, 3), null, 1, 0.001);
      log(`TAP SPEED clamp mod.tremolo @ ${fs / 1000} kHz: ${rows.join('; ')}`);
    }, 120000);
  }
});

/** In -> block (Speed wired from a Tap Tempo block) -> Out. */
function wiredTap(
  type: string,
  others: Record<string, ParamBinding>,
  tapParams: Record<string, ParamBinding> = {},
) {
  return patch(
    [
      ['in', 'io.input'],
      ['tap', 'control.tap', tapParams],
      ['b', type, others],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['tap.out', 'b.rate'],
      ['b.out', 'out.l'],
    ],
  );
}

describe('(b) a Tap Tempo block wired into a Speed: the same one cycle per tap', () => {
  for (const fs of RATES) {
    it(`mod.tremolo and mod.vibrato at ${fs / 1000} kHz, Longest time at its default (2 s)`, () => {
      const rows: string[] = [];
      for (const [type, others, track] of [
        ['mod.tremolo', { depth: c(50) }, 'level'],
        ['mod.vibrato', { depth: c(1) }, 'phase'],
      ] as const) {
        const got: number[] = [];
        for (const ms of [1000, 500, 250]) {
          const hz = rateAfterTaps(wiredTap(type, others), fs, ms, track, 1000 / ms);
          rows.push(`${type} ${ms} ms -> ${hz.toFixed(4)} Hz`);
          got.push(hz);
          expect(Math.abs(hz / (1000 / ms) - 1), `${type} ${ms}: ${hz}`).toBeLessThan(0.001);
        }
        expect(got[1]! > got[0]! && got[2]! > got[1]!).toBe(true);
      }
      log(`TAP SPEED (wired Tap Tempo block) @ ${fs / 1000} kHz: ${rows.join('; ')}`);
    }, 60000);

    it(`a wire whose range starts above the Longest time's rate is clamped there too (${fs / 1000} kHz)`, () => {
      // Longest time 2 s is 0.5 Hz, but the wire's range is 1.5..20 Hz: taps 1 s apart give 1.5 Hz.
      const base = wiredTap('mod.tremolo', { depth: c(50) });
      const g: PatchGraph = {
        ...base,
        nodes: base.nodes.map((x) =>
          x.id === 'b'
            ? {
                ...x,
                params: { ...x.params, rate: { ...x.params['rate']!, min: 1.5, max: 20 } as ParamBinding },
              }
            : x,
        ),
      };
      const slow = rateAfterTaps(g, fs, 1000, 'level', 1.5);
      const fast = rateAfterTaps(g, fs, 250, 'level', 4);
      log(
        `TAP SPEED wired, range 1.5..20 Hz @ ${fs / 1000} kHz: taps 1000 ms -> ${slow.toFixed(4)} Hz, 250 ms -> ${fast.toFixed(4)} Hz`,
      );
      expect(Math.abs(slow / 1.5 - 1)).toBeLessThan(0.001);
      expect(Math.abs(fast / 4 - 1)).toBeLessThan(0.001);
    }, 60000);
  }
});

/** Light 1 after every sample at `fs`. */
function light1At(g: PatchGraph, fs: number, n: number, controls: Controls): boolean[] {
  const { image } = build(atRate(g, fs));
  const e = createEmulator(fs);
  let state: ControlState = { ...IDLE };
  e.setControls(state);
  e.load(image);
  const pending = [...controls].sort((a, b) => a.at - b.at);
  const zero = new Float32Array(1);
  const out = new Float32Array(1);
  const res: boolean[] = [];
  for (let i = 0; i < n; i++) {
    while (pending.length && pending[0]!.at <= i) {
      state = { ...state, ...pending.shift()!.set };
      e.setControls(state);
    }
    e.process(zero, zero, out, out, 1);
    res.push(e.userOutputs()[0]);
  }
  return res;
}

describe('(c) an LED blinking with the tap tempo blinks once per tap', () => {
  const ledPatch = patch(
    [
      ['in', 'io.input'],
      ['out', 'io.output'],
      ['led', 'output.led', { mode: c('tap') }],
    ],
    [
      ['in.l', 'out.l'],
      ['in.r', 'out.r'],
    ],
  );
  for (const fs of RATES) {
    it(`taps 1000 / 500 / 250 ms apart blink at 1 / 2 / 4 Hz (${fs / 1000} kHz)`, () => {
      const rows: string[] = [];
      for (const ms of [1000, 500, 250]) {
        const t = twoTaps(fs, ms);
        const x = light1At(ledPatch, fs, t.second + 4 * fs, t.controls);
        const edges = x.flatMap((v, i) => (v && i > 0 && !x[i - 1] ? [i] : []));
        const hz = ((edges.length - 1) * fs) / (edges[edges.length - 1]! - edges[0]!);
        rows.push(`${ms} ms -> ${hz.toFixed(4)} Hz (${edges.length} blinks)`);
        expect(edges[0]).toBe(t.second);
        expect(Math.abs(hz / (1000 / ms) - 1)).toBeLessThan(1e-9);
      }
      log(`TAP LED @ ${fs / 1000} kHz: ${rows.join('; ')}`);
    });
  }
});

describe('(d) a Delay Time on tap: faster taps give shorter repeats', () => {
  /**
   * Where the first echo of an impulse comes out, in samples after the impulse: the centre of the echo, since the
   * delay interpolates between two samples (INTERP, IS p.38).
   */
  const echoAfter = (g: PatchGraph, fs: number, ms: number | null): number => {
    const t = ms === null ? { controls: [], second: 0 } : twoTaps(fs, ms);
    const at = t.second + 200;
    const n = at + Math.round(0.7 * fs);
    const out = run(atRate(g, fs), { n, left: (i) => (i === at ? 0.5 : 0), controls: t.controls }).l;
    let sum = 0;
    let moment = 0;
    for (let i = at + 1; i < n; i++) {
      sum += Math.abs(out[i]!);
      moment += Math.abs(out[i]!) * (i - at);
    }
    return sum > 0.4 ? moment / sum : -1;
  };
  const sugar = chainOf('time.delay', { time: onTap(1, 600), feedback: c(0) });
  const wired = patch(
    [
      ['in', 'io.input'],
      ['tap', 'control.tap'],
      ['b', 'time.delay', { feedback: c(0) }],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['tap.out', 'b.time'],
      ['b.out', 'out.l'],
    ],
  );
  for (const fs of RATES) {
    it(`Tap binding and wired Tap Tempo block, ${fs / 1000} kHz: echoes P after the note, up to 600 ms`, () => {
      const rows: string[] = [];
      for (const [name, g] of [
        ['binding', sugar],
        ['wired', wired],
      ] as const) {
        for (const ms of [1000, 500, 250, 125]) {
          const want = Math.round((Math.min(ms, 600) * fs) / 1000);
          const got = echoAfter(g, fs, ms);
          rows.push(
            `${name} ${ms} ms -> echo after ${got.toFixed(2)} samples (${((got * 1000) / fs).toFixed(2)} ms, repeats at ${(fs / got).toFixed(3)} Hz)`,
          );
          // Within 0.01% (0.5 sample at 500 ms, 48 kHz): the tapped time is a fraction of a sample short (see the
          // probe test below); the delay's own 600 ms scale is exact since it is written half an S.15 step up
          // (emitDelayOffset; it encoded one step low before, up to 1.3 samples early).
          expect(Math.abs(got - want), `${name} ${ms}`).toBeLessThanOrEqual(Math.max(0.1, want * 1e-4));
        }
      }
      log(`TAP DELAY @ ${fs / 1000} kHz: ${rows.join('; ')}`);
    });
  }
});

/**
 * The value a bound setting's register holds, sample by sample: lowering's shaped register for `param` of node
 * `node`, copied to the right output at the end of the program (kept alive across the program for that).
 */
function probe(g: PatchGraph, node: string, param: string, n: number, controls: Controls): number[] {
  const lowered = lower(g, BLOCKS);
  expect(lowered.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const ir = structuredClone(lowered.ir);
  const sym = `${node}::param.${param}`;
  for (const inst of ir.instances)
    for (const r of inst.resources) if (r.sym === sym) r.lifetime = 'persistent';
  ir.instances[ir.instances.length - 1]!.code.push({ op: 'cpy_sc', args: [{ phys: 'OUT1' }, { sym }] });
  const r = compile(ir);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n', { name: 'probe' });
  if (!a.image) throw new Error('probe did not assemble');
  const zero = new Float32Array(n);
  let state: ControlState = { ...IDLE };
  const changes = [{ at: 0, controls: state }];
  for (const ev of [...controls].sort((x, y) => x.at - y.at)) {
    state = { ...state, ...ev.set };
    changes.push({ at: ev.at, controls: state });
  }
  const [, right] = runProgram(a.image, [zero, zero], changes, n, { sampleRate: g.globals.sampleRate });
  return [...right];
}

describe('a time on tap is exactly the tapped time, clamped to the setting (ADR-023)', () => {
  const CASES: Array<[string, string, ParamBinding, number, Array<[number | null, number]>]> = [
    // [block, param, binding, param scale (ms per 1.0), [taps ms apart (null: none), expected ms]]
    [
      'dyn.compressor',
      'release',
      onTap(10, 2000),
      2000,
      [
        [null, 10],
        [5, 10],
        [100, 100],
        [500, 500],
        [1000, 1000],
        [2000, 2000],
        [3000, 2000],
      ],
    ],
    [
      'time.delay',
      'time',
      onTap(1, 600),
      600,
      [
        [null, 1],
        [250, 250],
        [500, 500],
        [1000, 600],
      ],
    ],
    [
      'time.comb',
      'time',
      onTap(1, 25),
      25,
      [
        [null, 1],
        [10, 10],
        [20, 20],
        [40, 25],
      ],
    ],
  ];
  for (const fs of RATES) {
    it(`compressor Release, delay Time and comb Time at ${fs / 1000} kHz`, () => {
      const rows: string[] = [];
      for (const [type, param, b, scale, taps] of CASES) {
        for (const [ms, want] of taps) {
          const t = ms === null ? { controls: [], second: 0 } : twoTaps(fs, ms);
          const v = probe(atRate(chainOf(type, { [param]: b }), fs), 'b', param, t.second + 200, t.controls);
          const got = v[v.length - 1]! * scale;
          rows.push(`${type} ${param}: taps ${ms ?? 'none'} -> ${got.toFixed(4)} ms`);
          // Within 0.01% (plus half an S.15 step of the setting's top at the clamped ends).
          const tol = Math.max(want * 1e-4, ms === null || ms !== want ? scale / 65536 : 0);
          expect(Math.abs(got - want), `${type} ${ms}: ${got} vs ${want}`).toBeLessThanOrEqual(tol);
        }
      }
      log(`TAP TIME @ ${fs / 1000} kHz: ${rows.join('; ')}`);
    });
  }

  it('above 48 kHz the program waits long enough: Release follows taps 500 ms and 1 s apart at 96 kHz', () => {
    // At 96 kHz the header's MAXTEMPO (32767 samples) is 0.34 s: taps further apart used to be ignored.
    const fs = 96000;
    for (const ms of [500, 1000]) {
      const t = twoTaps(fs, ms);
      const v = probe(
        atRate(chainOf('dyn.compressor', { release: onTap(10, 2000) }), fs),
        'b',
        'release',
        t.second + 200,
        t.controls,
      );
      const got = v[v.length - 1]! * 2000;
      log(`TAP TIME @ 96 kHz: Release, taps ${ms} ms apart -> ${got.toFixed(4)} ms`);
      expect(Math.abs(got - ms)).toBeLessThanOrEqual(ms * 1e-4);
    }
  });
});

describe('MAXTEMPO and the Longest time (ADR-023)', () => {
  const tapOnly = (fs: number, rangeMs?: number) =>
    atRate(
      patch(
        [
          ['in', 'io.input'],
          ['tap', 'control.tap', rangeMs === undefined ? {} : { range: c(rangeMs) }],
          ['b', 'time.delay', { feedback: c(0) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'b.in'],
          ['tap.out', 'b.time'],
          ['b.out', 'out.l'],
        ],
      ),
      fs,
    );
  // ADR-024: a header preset (`.sreg MAXTEMPO n`), never code; one preset, whatever the number of tap users.
  const maxTempoOf = (g: PatchGraph): number | undefined => {
    const { ir } = lower(g, BLOCKS);
    const code = ir.instances.flatMap((i) => i.code);
    expect(code.some((l) => 'op' in l && l.args.some((a) => 'phys' in a && a.phys === 'MAXTEMPO'))).toBe(
      false,
    );
    const p = ir.presets.filter((x) => x.sym === MAXTEMPO_PRESET_SYM);
    expect(p.length).toBeLessThanOrEqual(1);
    if (p[0]) expect(p[0].format).toBe('int');
    return p[0]?.value;
  };

  it('is raised to twice the Longest time when that is more than the header’s 32767 samples, never lowered', () => {
    expect(maxTempoOf(tapOnly(48000, 300))).toBeUndefined(); // 2 x 14400 = 28800 <= 32767
    expect(maxTempoOf(tapOnly(48000))).toBe(192000); // 2 x 2 s
    expect(maxTempoOf(tapOnly(96000, 600))).toBe(115200); // 2 x 57600: the case that used to fail above 48 kHz
    expect(maxTempoOf(tapOnly(32000, 20000))).toBe(1280000);
  });

  it('a sample rate that would need more than 32 bits is refused in plain words', () => {
    const { diagnostics } = lower(tapOnly(60_000_000, 20000), BLOCKS);
    const d = diagnostics.find((x) => x.code === 'TAP_TOO_SLOW');
    expect(d?.severity).toBe('error');
    expect(d?.message).toMatch(/can't wait 40 seconds between taps/);
  });
});
