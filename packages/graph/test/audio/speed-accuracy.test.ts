/**
 * Speed on a pot reads the rate it says, within 0.1%, for every block whose LFO rate can follow a control
 * (setupLfo users and the phaser's own Speed path), at 48 and 32 kHz. Real lower -> compile -> assemble ->
 * emulator. The emulator steps each sine LFO by LFOn_F / (2^31 - 1) radians per sample (DS_V1 p.13); the rate is
 * measured from the audio, not read from the LFO.
 *
 * Measurement: a 500 Hz tone (a whole number of samples per cycle at both rates) goes through the block; the
 * output is demodulated against the tone over a sliding one-cycle window. The LFO moves either the level
 * (tremolo; control.lfo through Gain) or the phase (vibrato, chorus, flanger, phaser: a moving delay or all-pass),
 * so that level or unwrapped phase is a periodic wave at the LFO rate. Its upward crossings of its mean (with
 * hysteresis, linearly interpolated) give the period over every whole cycle in the run.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { atRate, c, patch, run } from './harness.ts';
import { chainOf, onPot, onSwitch, pots, potReading } from './bindable-harness.ts';

const log = (s: string) => console.log(s);
const CARRIER = 500;

type Track = 'level' | 'phase';

interface Case {
  name: string;
  min: number;
  max: number;
  /** Rate multiplier of the measured LFO against the Speed setting (phaser Fast: 4). */
  mult?: number;
  track: Track;
  graph: (rate: ParamBinding) => PatchGraph;
  controls?: (p: number) => ReturnType<typeof pots>;
}

/** The LFO rate in Hz of `out`, a 500 Hz tone moved in level or phase by the LFO, at `fs`. */
export function lfoHz(out: number[], fs: number, skip: number, track: Track): number {
  const W = fs / CARRIER;
  const w = (2 * Math.PI * CARRIER) / fs;
  const pc = [0];
  const ps = [0];
  for (let i = 0; i < out.length; i++) {
    pc.push(pc[i]! + out[i]! * Math.cos(w * i));
    ps.push(ps[i]! + out[i]! * Math.sin(w * i));
  }
  const sig: number[] = [];
  let prev = 0;
  let unwrap = 0;
  for (let i = skip; i + W <= out.length; i++) {
    const re = pc[i + W]! - pc[i]!;
    const im = ps[i + W]! - ps[i]!;
    if (track === 'level') {
      sig.push(Math.hypot(re, im));
      continue;
    }
    const a = Math.atan2(im, re);
    if (sig.length) {
      let d = a - prev;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      unwrap += d;
    } else unwrap = a;
    prev = a;
    sig.push(unwrap);
  }
  const hi = sig.reduce((m, x) => Math.max(m, x), -Infinity);
  const lo = sig.reduce((m, x) => Math.min(m, x), Infinity);
  const mid = (hi + lo) / 2;
  const h = (hi - lo) / 4;
  const ups: number[] = [];
  let armed = false;
  for (let i = 1; i < sig.length; i++) {
    if (sig[i]! < mid - h) armed = true;
    if (armed && sig[i - 1]! < mid && sig[i]! >= mid) {
      ups.push(i - 1 + (mid - sig[i - 1]!) / (sig[i]! - sig[i - 1]!));
      armed = false;
    }
  }
  if (ups.length < 3) throw new Error(`only ${ups.length} cycles measured`);
  return ((ups.length - 1) * fs) / (ups[ups.length - 1]! - ups[0]!);
}

const tone = (fs: number) => (i: number) => 0.4 * Math.sin((2 * Math.PI * CARRIER * i) / fs);

const CASES: Case[] = [
  {
    name: 'mod.tremolo',
    min: 0.05,
    max: 20,
    track: 'level',
    graph: (rate) => chainOf('mod.tremolo', { rate, depth: c(50) }),
  },
  {
    name: 'mod.vibrato',
    min: 0.05,
    max: 20,
    track: 'phase',
    graph: (rate) => chainOf('mod.vibrato', { rate, depth: c(1) }),
  },
  {
    name: 'mod.chorus',
    min: 0.05,
    max: 20,
    track: 'phase',
    graph: (rate) => chainOf('mod.chorus', { rate, depth: c(2), mix: c(100) }),
  },
  {
    name: 'control.lfo (-> Gain)',
    min: 0.05,
    max: 20,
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
  {
    name: 'mod.flanger',
    min: 0.05,
    max: 5,
    track: 'phase',
    graph: (rate) => chainOf('mod.flanger', { rate, depth: c(1), feedback: c(0), mix: c(100) }),
  },
  {
    name: 'mod.phaser Normal',
    min: 0.05,
    max: 5,
    track: 'phase',
    graph: (rate) => chainOf('mod.phaser', { rate, feedback: c(0), mix: c(100) }),
  },
  {
    name: 'mod.phaser Fast',
    min: 0.05,
    max: 5,
    mult: 4,
    track: 'phase',
    graph: (rate) => chainOf('mod.phaser', { rate, feedback: c(0), mix: c(100), range: c('fast') }),
  },
  {
    name: 'mod.phaser Fast (range on Switch 1)',
    min: 0.05,
    max: 5,
    mult: 4,
    track: 'phase',
    graph: (rate) => chainOf('mod.phaser', { rate, feedback: c(0), mix: c(100), range: onSwitch(0, 0, 1) }),
    controls: (p) => [
      { at: 0, set: { pots: [p, 0, 0, 0, 0, 0], switches: [true, false, false, false, false] } },
    ],
  },
];

const POTS = [0.1, 0.4, 1];

describe('Speed on a pot reads the rate it says (within 0.1%)', () => {
  for (const fs of [48000, 32000]) {
    for (const k of CASES) {
      it(`${k.name} at ${fs / 1000} kHz`, () => {
        const rows: string[] = [];
        const checks: Array<[number, number, number, number]> = [];
        for (const p of POTS) {
          const mult = k.mult ?? 1;
          const setting = (k.min + (k.max - k.min) * p) * mult;
          const reading = (k.min + (k.max - k.min) * potReading(p)) * mult;
          const g = atRate(k.graph(onPot(0, k.min, k.max)), fs);
          const skip = Math.round(fs / 4);
          const n = skip + Math.round(fs * Math.max(3, 5 / setting));
          const out = run(g, { n, left: tone(fs), controls: k.controls ? k.controls(p) : pots(p) }).l;
          const got = lfoHz(out, fs, skip, k.track);
          const err = (got / setting - 1) * 100;
          rows.push(
            `pot ${p}: setting ${setting.toFixed(4)} Hz (reads ${reading.toFixed(4)}) -> ${got.toFixed(4)} Hz ` +
              `(${err >= 0 ? '+' : ''}${err.toFixed(3)}%)`,
          );
          checks.push([got, setting, reading, p]);
        }
        log(`SPEED ${k.name} @ ${fs / 1000} kHz: ${rows.join('; ')}`);
        for (const [got, setting, reading, p] of checks) {
          // Against the knob position and against what the chip's 12-bit pot reading asks for (DS_V1 p.20).
          expect(Math.abs(got / setting - 1), `${k.name} pot ${p}: ${got} vs ${setting}`).toBeLessThan(0.001);
          expect(Math.abs(got / reading - 1), `${k.name} pot ${p}: ${got} vs ${reading}`).toBeLessThan(0.001);
        }
      }, 60000);
    }
  }
});

describe('the measurement itself', () => {
  it('reads a constant Speed (header preset, exact LFOn_F) to within 0.01%', () => {
    for (const fs of [48000, 32000]) {
      for (const hz of [2, 8, 19.5]) {
        const g = atRate(chainOf('mod.tremolo', { rate: c(hz), depth: c(50) }), fs);
        const skip = Math.round(fs / 4);
        const out = run(g, { n: skip + fs * 3, left: tone(fs) }).l;
        const got = lfoHz(out, fs, skip, 'level');
        expect(Math.abs(got / hz - 1), `${fs} ${hz}: ${got}`).toBeLessThan(1e-4);
      }
    }
  });
});
