/**
 * A/B level matching (brief §4.4): how loud a program plays a source, measured by running the assembled program
 * on the emulator (A1's `runProgram`), not estimated. Pure, so Node tests and the measuring worker share it.
 */
import type { ControlState, ProgramImage, TestSignal } from '@fxstudio/contracts';
import { renderClip, renderSignal } from '@fxstudio/audio';
import { runProgram } from '@fxstudio/fxcore-core';
import { sourceFor } from './sources.ts';

/** Seconds of the source that are measured (the built-in clips loop every 2 to 4 seconds). */
export const MEASURE_SECONDS = 4;
/** Skipped at the start so filters, smoothed knobs and echoes settle first. */
export const SETTLE_SECONDS = 0.25;
/** Quieter than this counts as silence: no trim is computed against it. */
export const SILENCE_DB = -90;

export interface Loudness {
  /** RMS of both channels after the settle time, in dBFS (-Infinity for digital silence). */
  rmsDb: number;
  peakDb: number;
  /** Samples at or above the clip threshold. */
  clippedSamples: number;
}

/** The same mono source the simulator plays (`sourceFor(key)`), `seconds` long, from its first sample. */
export function sourceSamples(key: string, sampleRate: number, seconds = MEASURE_SECONDS): Float32Array {
  const src = sourceFor(key);
  const frames = Math.round(seconds * sampleRate);
  if (src.kind === 'clip') {
    const clip = renderClip(src.id, sampleRate)[0]!;
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i += clip.length)
      out.set(clip.subarray(0, Math.min(clip.length, frames - i)), i);
    return out;
  }
  return renderSignal((src.kind === 'test' ? src.signal : 'sine') as TestSignal, sampleRate, frames);
}

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** Peak level the audio meters call clipping (A4's CLIP_THRESHOLD_DB, -0.5 dBFS). */
export const CLIP_LEVEL = 10 ** (-0.5 / 20);

/** Run `image` on the emulator with `input` in both channels and measure its output. */
export function measureLoudness(
  image: ProgramImage,
  input: Float32Array,
  controls: ControlState,
  sampleRate: number,
): Loudness {
  const [l, r] = runProgram(image, [input, input], controls, input.length, { sampleRate });
  const start = Math.min(l.length, Math.round(SETTLE_SECONDS * sampleRate));
  let sum = 0;
  let peak = 0;
  let clipped = 0;
  for (let i = start; i < l.length; i++) {
    const a = l[i]!;
    const b = r[i]!;
    sum += a * a + b * b;
    const m = Math.max(Math.abs(a), Math.abs(b));
    if (m > peak) peak = m;
    if (m >= CLIP_LEVEL) clipped++;
  }
  const n = 2 * (l.length - start);
  return { rmsDb: n > 0 ? toDb(Math.sqrt(sum / n)) : -Infinity, peakDb: toDb(peak), clippedSamples: clipped };
}

/**
 * Trims (dB, never positive) that make A and B equally loud: the louder side is turned down by the difference.
 * If either side is silent there is nothing to match, so both trims are 0.
 */
export function matchTrims(a: number, b: number): { a: number; b: number } {
  if (!(a > SILENCE_DB) || !(b > SILENCE_DB)) return { a: 0, b: 0 };
  const d = Math.round((a - b) * 10) / 10;
  return d > 0 ? { a: -d, b: 0 } : { a: 0, b: d === 0 ? 0 : d };
}
