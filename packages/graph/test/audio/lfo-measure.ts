/**
 * The rate of an LFO from the audio it moves (speed-accuracy.test.ts, tap-tempo.test.ts). A 500 Hz tone (a whole
 * number of samples per cycle at 48 and 32 kHz) goes through the block; the output is demodulated against the
 * tone over a sliding one-cycle window. The LFO moves either the level (tremolo; control.lfo through Gain) or the
 * phase (vibrato, chorus, flanger, phaser: a moving delay or all-pass), so that level or unwrapped phase is a
 * periodic wave at the LFO rate. Its upward crossings of its mean (with hysteresis, linearly interpolated) give
 * the period over every whole cycle in the run.
 */
export const CARRIER = 500;

export type Track = 'level' | 'phase';

/** The 500 Hz test tone at `fs`. */
export const tone = (fs: number) => (i: number) => 0.4 * Math.sin((2 * Math.PI * CARRIER * i) / fs);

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
