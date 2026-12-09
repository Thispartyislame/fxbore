/**
 * Feedback must not make the phaser or the flanger louder (a real guitar's sustained notes clipped the chip
 * output). Steady sines at -12 dBFS through the real lower -> compile -> assemble -> emulator; the peak output
 * over at least one whole sweep, against the input. For every frequency the peak with feedback (constant, or
 * bound to a pot) stays at or below the larger of 0 dB and the Feedback-0 peak (+0.1 dB measuring slack; the
 * moving stages themselves reach up to +1.5 dB at 82 Hz with no feedback, 8 stages on Fast), and the loudest
 * frequency stays within 1 dB of 0 dB, or of the Feedback-0 peak if that is lower (positive feedback; negative
 * flanger feedback mixed with the dry sound is quieter).
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { atRate, c, chain, db, run, sineAt, type RunOpts } from './harness.ts';
import { onPot, peakOf, pots } from './bindable-harness.ts';

const AMP = 10 ** (-12 / 20);
const FREQS = [82, 147, 300, 1000, 2000, 5000];
const SLACK = 0.1;
const log = (s: string) => console.log(s);

/** Peak output / input in dB over `secs` after 0.2 s of settling. */
function peakDb(g: PatchGraph, hz: number, secs: number, controls?: RunOpts['controls']): number {
  const fs = g.globals.sampleRate;
  const settle = Math.round(fs * 0.2);
  const { l } = run(g, { n: settle + Math.round(fs * secs), left: sineAt(hz, AMP, fs), controls });
  return db(peakOf(l.slice(settle)) / AMP);
}

interface Setting {
  label: string;
  fb: ParamBinding;
  controls?: RunOpts['controls'];
  /** Positive feedback (or none): the loudest frequency stays within 1 dB of Feedback 0. */
  floor: boolean;
}

/** Runs every setting at every frequency and checks the bounds against the first setting (Feedback 0). */
function check(
  name: string,
  build: (fb: ParamBinding) => PatchGraph,
  secs: number,
  settings: Setting[],
): void {
  const rows = settings.map((s) => FREQS.map((hz) => peakDb(build(s.fb), hz, secs, s.controls)));
  const ref = rows[0]!;
  settings.forEach((s, i) => log(`${name} ${s.label}: ${rows[i]!.map((v) => v.toFixed(2)).join(' ')}`));
  settings.forEach((s, i) => {
    const row = rows[i]!;
    row.forEach((v, k) => {
      expect(v, `${name} ${s.label} at ${FREQS[k]} Hz`).toBeLessThanOrEqual(Math.max(0, ref[k]!) + SLACK);
    });
    if (s.floor)
      expect(Math.max(...row), `${name} ${s.label} loudest`).toBeGreaterThanOrEqual(
        Math.min(0, Math.max(...ref)) - 1,
      );
  });
}

describe('mod.phaser: feedback keeps the level', () => {
  const settings: Setting[] = [
    { label: 'fb 0', fb: c(0), floor: true },
    { label: 'fb 20', fb: c(20), floor: true },
    { label: 'fb 50', fb: c(50), floor: true },
    { label: 'fb 80', fb: c(80), floor: true },
    { label: 'fb pot 40', fb: onPot(0, 0, 80), controls: pots(0.5), floor: true },
    { label: 'fb pot 80', fb: onPot(0, 0, 80), controls: pots(1), floor: true },
  ];
  const cases: Array<[stages: string, range: string, fs: number, mix: number]> = [
    ['4', 'normal', 48000, 50],
    ['8', 'normal', 48000, 50],
    ['4', 'fast', 48000, 50],
    ['8', 'fast', 48000, 50],
    ['4', 'normal', 32000, 50],
    ['8', 'fast', 32000, 50],
    ['4', 'normal', 48000, 100],
    ['8', 'normal', 48000, 100],
  ];
  for (const [stages, range, fs, mix] of cases) {
    it(`${stages} stages, ${range}, ${fs / 1000} kHz, Mix ${mix}%`, () => {
      // Speed 1 Hz: one whole sweep in 1 s (Normal) or 0.25 s (Fast).
      const build = (fb: ParamBinding) =>
        atRate(
          chain('mod.phaser', {
            rate: c(1),
            depth: c(100),
            mix: c(mix),
            stages: c(stages),
            range: c(range),
            feedback: fb,
          }),
          fs,
        );
      check(`phaser ${stages}/${range}/${fs}/${mix}`, build, range === 'fast' ? 0.3 : 1.1, settings);
    }, 120_000);
  }
});

describe('mod.flanger: feedback keeps the level', () => {
  const settings: Setting[] = [
    { label: 'fb 0', fb: c(0), floor: true },
    { label: 'fb 30', fb: c(30), floor: true },
    { label: 'fb 70', fb: c(70), floor: true },
    { label: 'fb 95', fb: c(95), floor: true },
    { label: 'fb -30', fb: c(-30), floor: false },
    { label: 'fb -95', fb: c(-95), floor: false },
    { label: 'fb pot 95', fb: onPot(0, -95, 95), controls: pots(1), floor: true },
    { label: 'fb pot -95', fb: onPot(0, -95, 95), controls: pots(0), floor: false },
  ];
  for (const [depth, mix] of [
    [3, 50],
    [8, 50],
    [3, 100],
  ] as const) {
    it(`Depth ${depth} ms, Mix ${mix}%`, () => {
      // Speed 0.5 Hz: one whole sweep in 2 s.
      const build = (fb: ParamBinding) =>
        chain('mod.flanger', { rate: c(0.5), depth: c(depth), mix: c(mix), feedback: fb });
      check(`flanger ${depth}/${mix}`, build, 2.1, settings);
    }, 120_000);
  }
});
