import type { TestSignal } from '@fxstudio/contracts';

/**
 * Built-in test signals (brief §4.4). Pure and allocation-free once created, so the same code runs in the
 * AudioWorklet and in Node tests. Deterministic: noise uses a seeded PRNG, never Math.random.
 */

export const DEFAULT_LEVEL_DB = -12;
export const DEFAULT_SINE_HZ = 440;

export interface SignalParams {
  /** Sine frequency. Default 440 Hz. */
  freqHz?: number;
  /** Peak level in dBFS. Default -12 dBFS. */
  levelDb?: number;
  /** Logarithmic sweep, repeated. Default 20 Hz -> 20 kHz over 5 s (capped below Nyquist). */
  sweep?: { startHz: number; endHz: number; seconds: number };
  /** One impulse every this many seconds. Default 1 s. */
  impulsePeriodSec?: number;
  /** Noise seed. Default 1. */
  seed?: number;
}

export interface SignalGenerator {
  readonly kind: TestSignal;
  /** Write `frames` samples into `out` starting at `offset`. */
  fill(out: Float32Array, frames?: number, offset?: number): void;
  /** Back to sample 0 (and the initial noise seed). */
  reset(): void;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

const TWO_PI = 2 * Math.PI;

export function createSignalGenerator(
  kind: TestSignal,
  sampleRate: number,
  p: SignalParams = {},
): SignalGenerator {
  if (!(sampleRate > 0)) throw new RangeError(`sampleRate must be > 0 (got ${sampleRate})`);
  const level = dbToGain(p.levelDb ?? DEFAULT_LEVEL_DB);
  const nyquist = sampleRate / 2;

  switch (kind) {
    case 'silence':
      return {
        kind,
        fill: (out, frames = out.length, offset = 0) => out.fill(0, offset, offset + frames),
        reset() {},
      };

    case 'sine': {
      const freq = Math.min(Math.max(p.freqHz ?? DEFAULT_SINE_HZ, 0), nyquist);
      const inc = (TWO_PI * freq) / sampleRate;
      let phase = 0;
      return {
        kind,
        fill(out, frames = out.length, offset = 0) {
          for (let i = 0; i < frames; i++) {
            out[offset + i] = level * Math.sin(phase);
            phase += inc;
            if (phase >= TWO_PI) phase -= TWO_PI;
          }
        },
        reset: () => void (phase = 0),
      };
    }

    case 'sweep': {
      const s = p.sweep ?? { startHz: 20, endHz: 20000, seconds: 5 };
      const f0 = Math.max(s.startHz, 1e-3);
      const f1 = Math.min(Math.max(s.endHz, f0), nyquist * 0.999);
      const length = Math.max(1, Math.round(s.seconds * sampleRate));
      const ratio = Math.pow(f1 / f0, 1 / length);
      let phase = 0;
      let n = 0;
      let freq = f0;
      return {
        kind,
        fill(out, frames = out.length, offset = 0) {
          for (let i = 0; i < frames; i++) {
            out[offset + i] = level * Math.sin(phase);
            phase += (TWO_PI * freq) / sampleRate;
            if (phase >= TWO_PI) phase -= TWO_PI;
            freq *= ratio;
            if (++n >= length) {
              n = 0;
              freq = f0;
              phase = 0;
            }
          }
        },
        reset() {
          phase = 0;
          n = 0;
          freq = f0;
        },
      };
    }

    case 'impulse': {
      const period = Math.max(1, Math.round((p.impulsePeriodSec ?? 1) * sampleRate));
      let n = 0;
      return {
        kind,
        fill(out, frames = out.length, offset = 0) {
          for (let i = 0; i < frames; i++) {
            out[offset + i] = n === 0 ? level : 0;
            if (++n >= period) n = 0;
          }
        },
        reset: () => void (n = 0),
      };
    }

    case 'noise': {
      const seed0 = (p.seed ?? 1) >>> 0 || 1;
      let state = seed0;
      return {
        kind,
        fill(out, frames = out.length, offset = 0) {
          for (let i = 0; i < frames; i++) {
            // xorshift32: deterministic white noise, uniform in [-level, level)
            state ^= state << 13;
            state ^= state >>> 17;
            state ^= state << 5;
            state >>>= 0;
            out[offset + i] = level * (state / 0x80000000 - 1);
          }
        },
        reset: () => void (state = seed0),
      };
    }

    default: {
      const never: never = kind;
      throw new Error(`Unknown test signal ${String(never)}`);
    }
  }
}

/** Convenience: render `frames` samples of a signal from its start. */
export function renderSignal(
  kind: TestSignal,
  sampleRate: number,
  frames: number,
  p: SignalParams = {},
): Float32Array {
  const out = new Float32Array(frames);
  createSignalGenerator(kind, sampleRate, p).fill(out);
  return out;
}
