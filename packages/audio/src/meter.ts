import type { Meter } from '@fxstudio/contracts';

/** Levels below this are reported as this value instead of -Infinity, so the UI never sees non-finite numbers. */
export const METER_FLOOR_DB = -120;
/**
 * Samples at or above this magnitude count as clipped: -0.5 dBFS. Audio I/O is S.31 (tops out one LSB below
 * 1.0), and the chip's own OUTn overflow flags trip "within 0.5 dB of full scale", so the meter's clip light
 * matches the hardware's. Source: docs/FXCORE_FACTS.md (FXCore_DS_V1 p.11, p.16).
 */
export const CLIP_THRESHOLD_DB = -0.5;
export const CLIP_THRESHOLD = Math.pow(10, CLIP_THRESHOLD_DB / 20);

export function gainToDb(g: number): number {
  return g > 0 ? Math.max(METER_FLOOR_DB, 20 * Math.log10(g)) : METER_FLOOR_DB;
}

/**
 * Accumulates peak / RMS / clip over many audio blocks without allocating, then reports a `Meter`.
 * Pure: usable in the AudioWorklet and in Node tests.
 */
export class MeterAccumulator {
  private peak: [number, number] = [0, 0];
  private sumSq: [number, number] = [0, 0];
  private count = 0;
  private clip = false;

  constructor(private readonly clipThreshold = CLIP_THRESHOLD) {}

  /** Add `frames` frames of `l`/`r` starting at `offset`. */
  add(l: Float32Array, r: Float32Array, frames = Math.min(l.length, r.length), offset = 0): void {
    let pl = this.peak[0];
    let pr = this.peak[1];
    let sl = this.sumSq[0];
    let sr = this.sumSq[1];
    let clip = this.clip;
    for (let i = offset; i < offset + frames; i++) {
      const a = l[i]!;
      const b = r[i]!;
      const aa = a < 0 ? -a : a;
      const bb = b < 0 ? -b : b;
      if (aa > pl) pl = aa;
      if (bb > pr) pr = bb;
      sl += a * a;
      sr += b * b;
      if (aa >= this.clipThreshold || bb >= this.clipThreshold || a !== a || b !== b) clip = true;
    }
    this.peak[0] = pl;
    this.peak[1] = pr;
    this.sumSq[0] = sl;
    this.sumSq[1] = sr;
    this.clip = clip;
    this.count += frames;
  }

  read(): Meter {
    const n = this.count || 1;
    return {
      peakDb: [gainToDb(this.peak[0]), gainToDb(this.peak[1])],
      rmsDb: [gainToDb(Math.sqrt(this.sumSq[0] / n)), gainToDb(Math.sqrt(this.sumSq[1] / n))],
      clipped: this.clip,
    };
  }

  get frames(): number {
    return this.count;
  }

  reset(): void {
    this.peak[0] = this.peak[1] = 0;
    this.sumSq[0] = this.sumSq[1] = 0;
    this.count = 0;
    this.clip = false;
  }
}

/** Peak / RMS / clip of one stereo block. */
export function measure(l: Float32Array, r: Float32Array = l, clipThreshold = CLIP_THRESHOLD): Meter {
  const acc = new MeterAccumulator(clipThreshold);
  acc.add(l, r);
  return acc.read();
}
