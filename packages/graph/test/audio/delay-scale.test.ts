/**
 * A controlled delay time lands where the pot or the taps ask (Steve: "Fix all issues"). Every block that reads a
 * delay line at a controlled time: time.delay, time.multitap (each tap), time.pingpong, time.comb, time.allpass.
 * An impulse goes in; the echo comes out spread over two samples by INTERP (IS p.38), so its centre (the first
 * moment of |out| around the expected place) is the delay in samples, to about 1e-4 sample. Real lower ->
 * compile -> assemble -> emulator, at 48 and 32 kHz; hardware parity is UNVERIFIED.
 *
 * Bar: within 0.1 sample, or within 0.01% of the time for long times (more than 1000 samples), of what the
 * chip's pot reading (round(p * 4095) / 4096, DS_V1 p.21-22) or the tapped time asks for.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { atRate, c, patch, run } from './harness.ts';
import { chainOf, onPot, potReading } from './bindable-harness.ts';

const log = (s: string) => console.log(s);
const RATES = [48000, 32000] as const;
const POTS = [0.1, 0.5, 1] as const;
const TAPS = [125, 250, 500] as const;
const IMPULSE = 0.5;

/** The allowed error in samples for a delay of `d` samples. */
const tolerance = (d: number) => Math.max(0.1, 1e-4 * d);

interface Block {
  type: string;
  min: number;
  max: number;
  /** The other settings, fixed so one clean echo comes out near each expected place. */
  others: Record<string, ParamBinding>;
  /** Output port read for the echo. */
  port: 'out' | 'l';
  /** Where the echoes are, as fractions of the time (multitap: one per tap). */
  at: number[];
}

const BLOCKS_UNDER_TEST: Block[] = [
  { type: 'time.delay', min: 1, max: 600, others: { feedback: c(0) }, port: 'out', at: [1] },
  {
    type: 'time.multitap',
    min: 20,
    max: 300,
    others: { feedback: c(0), taps: c('3'), fade: c(70) },
    port: 'out',
    at: [1 / 3, 2 / 3, 1],
  },
  {
    type: 'time.pingpong',
    min: 20,
    max: 200,
    others: { feedback: c(0), mix: c(100) },
    port: 'l',
    at: [1],
  },
  { type: 'time.comb', min: 1, max: 25, others: { feedback: c(50) }, port: 'out', at: [1] },
  { type: 'time.allpass', min: 1, max: 50, others: { amount: c(50) }, port: 'out', at: [1] },
];

/** In.l -> block -> Out.l with `time` bound as given. */
function graphOf(b: Block, time: ParamBinding): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['b', b.type, { ...b.others, time }],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      [`b.${b.port}`, 'out.l'],
    ],
  );
}

/** Wired Tap Tempo block -> time (the other tap path, besides the Tap binding). */
function wiredTap(b: Block): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['tap', 'control.tap'],
      ['b', b.type, b.others],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['tap.out', 'b.time'],
      [`b.${b.port}`, 'out.l'],
    ],
  );
}

type Controls = NonNullable<Parameters<typeof run>[1]['controls']>;

/** Centre of the echo of an impulse at `at`, within 4 samples of each expected delay in `want`. */
function echoCentres(g: PatchGraph, at: number, want: number[], controls: Controls): number[] {
  const n = at + Math.ceil(Math.max(...want)) + 8;
  const out = run(g, { n, left: (i) => (i === at ? IMPULSE : 0), controls }).l;
  return want.map((w) => {
    let sum = 0;
    let moment = 0;
    for (let k = Math.max(1, Math.floor(w) - 4); k <= Math.ceil(w) + 4; k++) {
      const v = Math.abs(out[at + k] ?? 0);
      sum += v;
      moment += v * k;
    }
    return sum > 0 ? moment / sum : NaN;
  });
}

/** Two taps (100-sample presses) `ms` apart from sample 100; returns the controls and the second tap. */
function twoTaps(fs: number, ms: number): { controls: Controls; second: number } {
  const p = Math.round((ms * fs) / 1000);
  return {
    controls: [
      { at: 100, set: { tap: true } },
      { at: 200, set: { tap: false } },
      { at: 100 + p, set: { tap: true } },
      { at: 200 + p, set: { tap: false } },
    ],
    second: 100 + p,
  };
}

describe('a controlled delay time is where the pot asks (within 0.1 sample or 0.01%)', () => {
  for (const fs of RATES) {
    it(`Time on Pot 1 at 0.1, 0.5 and 1, ${fs / 1000} kHz`, () => {
      const rows: string[] = [];
      const bad: string[] = [];
      let worst = 0;
      for (const b of BLOCKS_UNDER_TEST) {
        for (const p of POTS) {
          const ms = b.min + (b.max - b.min) * potReading(p);
          const want = b.at.map((f) => (f * ms * fs) / 1000);
          const pots = [p, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
          const got = echoCentres(atRate(graphOf(b, onPot(0, b.min, b.max)), fs), 2000, want, [
            { at: 0, set: { pots } },
          ]);
          got.forEach((g, k) => {
            const err = g - want[k]!;
            worst = Math.max(worst, Math.abs(err) / tolerance(want[k]!));
            rows.push(
              `${b.type}${b.at.length > 1 ? ` tap ${k + 1}` : ''} pot ${p}: ${ms.toFixed(3)} ms = ${want[k]!.toFixed(3)} -> ${g.toFixed(3)} samples (${err >= 0 ? '+' : ''}${err.toFixed(3)})`,
            );
            if (Math.abs(err) > tolerance(want[k]!)) bad.push(rows[rows.length - 1]!);
          });
        }
      }
      log(
        `DELAY SCALE POT @ ${fs / 1000} kHz (worst ${worst.toFixed(3)} of the bar):\n  ${rows.join('\n  ')}`,
      );
      expect(bad).toEqual([]);
    });
  }
});

describe('a delay time on tap tempo is the tapped time (within 0.1 sample or 0.01%)', () => {
  const onTap = (min: number, max: number): ParamBinding => ({
    kind: 'tap',
    min,
    max,
    curve: 'linear',
    smoothingMs: 0,
    invert: false,
  });
  for (const fs of RATES) {
    it(`taps 125, 250 and 500 ms apart, binding and wired, ${fs / 1000} kHz`, () => {
      const rows: string[] = [];
      const bad: string[] = [];
      let worst = 0;
      for (const b of BLOCKS_UNDER_TEST) {
        for (const [path, g] of [
          ['binding', graphOf(b, onTap(b.min, b.max))],
          ['wired', wiredTap(b)],
        ] as const) {
          for (const ms of TAPS) {
            const t = twoTaps(fs, ms);
            // The tapped time is a whole number of samples (P); clamped to the setting's range.
            const p = Math.round((ms * fs) / 1000);
            const top = (b.max * fs) / 1000;
            // A wired Tap Tempo block spreads its 0..1 over the param's full range (ADR-023: exact P, clamped).
            const d = Math.min(p, top);
            const want = b.at.map((f) => f * d);
            const got = echoCentres(atRate(g, fs), t.second + 200, want, t.controls);
            got.forEach((v, k) => {
              const err = v - want[k]!;
              worst = Math.max(worst, Math.abs(err) / tolerance(want[k]!));
              rows.push(
                `${b.type}${b.at.length > 1 ? ` tap ${k + 1}` : ''} ${path} ${ms} ms: ${want[k]!.toFixed(3)} -> ${v.toFixed(3)} samples (${err >= 0 ? '+' : ''}${err.toFixed(3)})`,
              );
              if (Math.abs(err) > tolerance(want[k]!)) bad.push(rows[rows.length - 1]!);
            });
          }
        }
      }
      log(
        `DELAY SCALE TAP @ ${fs / 1000} kHz (worst ${worst.toFixed(3)} of the bar):\n  ${rows.join('\n  ')}`,
      );
      expect(bad).toEqual([]);
    });
  }
});

describe('a fixed time is untouched: the measure reads it exactly', () => {
  it('time.delay 350 ms at 48 kHz echoes after 16800 samples', () => {
    const [got] = echoCentres(
      atRate(chainOf('time.delay', { time: c(350), feedback: c(0) }), 48000),
      2000,
      [16800],
      [],
    );
    expect(got).toBeCloseTo(16800, 3);
  });
});

describe('a share of a line that is not a whole number of samples (emitDelayOffset with SRA)', () => {
  it('time.multitap, 4 taps at 44.1 kHz: 13230 / 4 = 3307.5 samples per tap, every tap within the bar', () => {
    const fs = 44100;
    const b: Block = { ...BLOCKS_UNDER_TEST[1]!, others: { feedback: c(0), taps: c('4'), fade: c(70) } };
    const rows: string[] = [];
    for (const p of POTS) {
      const ms = b.min + (b.max - b.min) * potReading(p);
      const want = [1, 2, 3, 4].map((i) => (i * ms * fs) / 4000);
      const pots = [p, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
      const got = echoCentres(atRate(graphOf(b, onPot(0, b.min, b.max)), fs), 2000, want, [
        { at: 0, set: { pots } },
      ]);
      got.forEach((g, k) => {
        rows.push(`tap ${k + 1} pot ${p}: ${want[k]!.toFixed(3)} -> ${g.toFixed(3)}`);
        expect(Math.abs(g - want[k]!), `tap ${k + 1} pot ${p}`).toBeLessThanOrEqual(tolerance(want[k]!));
      });
    }
    log(`DELAY SCALE MULTITAP 4 @ 44.1 kHz: ${rows.join('; ')}`);
  });
});
