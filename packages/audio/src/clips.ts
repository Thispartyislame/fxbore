/*
 * Built-in clips (brief §4.4: "DI guitar loops"), for `setSource({ kind: 'clip', id })` and lesson `play`
 * steps. We have no licensed recordings, so every clip is SYNTHESIZED here: plucked strings by Karplus–Strong,
 * drums by a pitched oscillator and filtered noise. No downloaded audio, no third-party samples.
 *
 * Determinism (same samples on every machine and every JS engine: V8 in WebView2/Chromium/Node, JavaScriptCore
 * in macOS WKWebView): the synthesis uses only IEEE-754 basic operations (+ − × ÷), which every engine rounds
 * identically, plus integer xorshift noise with fixed seeds. It never calls Math.sin/cos/exp/pow/random,
 * whose last bits may differ between engines. Pitches come from multiplying by a fixed semitone ratio,
 * oscillators are recursive rotations. Tests pin a hash of the output.
 *
 * Every clip is mono (the host plays one channel into both emulator inputs), loops seamlessly (the tail that
 * rings past the loop end is folded back onto the start), and is normalized to a peak of −6 dBFS (0.5), the
 * level of a hot DI signal, which leaves headroom for gain lessons to drive into clipping on purpose.
 */

export interface ClipInfo {
  /** Stable id used by `AudioSource { kind: 'clip' }` and lesson `play` steps. Never rename. */
  id: string;
  /** Beginner-facing name. */
  title: string;
  /** One plain sentence: what you hear and what it's good for. */
  description: string;
  /** Loop length in seconds (exact at any sample rate up to rounding to whole samples). */
  seconds: number;
}

/** Peak level of every clip, linear (−6.02 dBFS). */
export const CLIP_PEAK = 0.5;

export const CLIPS: readonly ClipInfo[] = [
  {
    id: 'guitar-riff',
    title: 'Guitar riff',
    description:
      'A clean electric-guitar-style riff, one note at a time. The default sound for most lessons.',
    seconds: 4,
  },
  {
    id: 'guitar-chords',
    title: 'Strummed chords',
    description: 'Four chords strummed down, one per beat-pair. Good for hearing chorus, reverb and drive.',
    seconds: 8,
  },
  {
    id: 'guitar-note',
    title: 'Single note',
    description: 'One note, then quiet. Easy to hear echoes and reverb tails.',
    seconds: 4,
  },
  {
    id: 'bass-note',
    title: 'Bass note',
    description: 'A low bass note that slowly fades. Good for hearing filters and octave effects.',
    seconds: 4,
  },
  {
    id: 'drum-beat',
    title: 'Drum beat',
    description: 'A simple kick-and-hi-hat beat at 120 BPM. Good for tap tempo and tremolo timing.',
    seconds: 2,
  },
];

export function clipInfo(id: string): ClipInfo | undefined {
  return CLIPS.find((c) => c.id === id);
}

/**
 * Render a clip at `sampleRate`. Returns one channel per output channel (mono clips: one array). Fresh arrays
 * every call, so the caller may transfer them. Throws for an unknown id.
 */
export function renderClip(id: string, sampleRate: number): Float32Array[] {
  if (!(sampleRate >= 8000 && sampleRate <= 192000))
    throw new RangeError(`sampleRate must be 8000..192000 Hz (got ${sampleRate})`);
  const info = clipInfo(id);
  if (!info)
    throw new Error(
      `There is no built-in clip called "${id}". Built-in clips: ${CLIPS.map((c) => c.id).join(', ')}.`,
    );
  const length = Math.round(info.seconds * sampleRate);
  const mix = new Clip(length, sampleRate);
  RENDERERS[info.id]!(mix);
  return [mix.finish()];
}

/**
 * FNV-1a 32-bit hash of the samples' little-endian float32 bytes, as 8 hex digits. Used to pin clip output in
 * tests and to compare engines (scripts/clips-engine-check.mjs).
 */
export function clipHash(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const le = new DataView(new ArrayBuffer(4));
  let h = 0x811c9dc5;
  for (let i = 0; i < samples.length; i++) {
    le.setFloat32(0, samples[i]!, true);
    for (let b = 0; b < 4; b++) {
      h ^= le.getUint8(b);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + bytes.length;
}

// ---------------------------------------------------------------------------------------------------------
// Arithmetic-only building blocks

const SEMITONE = 1.0594630943592953; // 2^(1/12), as a literal so no engine computes it
const A4_HZ = 440;

/** Equal-tempered frequency of a MIDI note, by repeated multiplication from A4 (note 69). */
export function noteHz(midi: number): number {
  let f = A4_HZ;
  for (let n = 69; n < midi; n++) f *= SEMITONE;
  for (let n = 69; n > midi; n--) f /= SEMITONE;
  return f;
}

/** cos(x) for |x| ≤ π/2 by its Taylor series (deterministic; error < 1e-15 in that range). */
function cosSmall(x: number): number {
  const x2 = x * x;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 12; k++) {
    term *= -x2 / ((2 * k - 1) * (2 * k));
    sum += term;
  }
  return sum;
}

/** Seeded xorshift32 noise in [-1, 1). */
class Noise {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    let s = this.s;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.s = s >>> 0;
    return this.s / 0x80000000 - 1;
  }
}

/** Mix buffer with a tail; `finish()` folds the tail onto the start (seamless loop) and normalizes. */
class Clip {
  readonly buf: Float64Array;
  constructor(
    readonly length: number,
    readonly sampleRate: number,
    tailSeconds = 4,
  ) {
    this.buf = new Float64Array(length + Math.round(tailSeconds * sampleRate));
  }

  samples(seconds: number): number {
    return Math.round(seconds * this.sampleRate);
  }

  finish(): Float32Array {
    const { buf, length } = this;
    const out = new Float64Array(length);
    for (let i = 0; i < buf.length; i++) out[i % length]! += buf[i]!;
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const a = out[i]! < 0 ? -out[i]! : out[i]!;
      if (a > peak) peak = a;
    }
    const g = peak > 0 ? CLIP_PEAK / peak : 0;
    const res = new Float32Array(length);
    for (let i = 0; i < length; i++) res[i] = out[i]! * g;
    return res;
  }
}

interface PluckOpts {
  /** 0..1: how bright the pick attack is (one-pole lowpass on the excitation). */
  brightness: number;
  /** Seconds to fade by 60 dB while the note is held. Short = palm mute. */
  ring: number;
  /** Seconds before the note is damped (fingers lift). */
  duration: number;
  /** Linear amplitude. */
  gain: number;
  /** Where along the string it's picked, 0..0.5 (comb on the excitation). */
  pickPos: number;
  seed: number;
}

const PLUCK_DEFAULTS: PluckOpts = {
  brightness: 0.55,
  ring: 4,
  duration: 1,
  gain: 1,
  pickPos: 0.18,
  seed: 1,
};

/**
 * Karplus–Strong plucked string with an allpass fractional delay for tuning, added into `clip` at `start`
 * seconds. Stops when it has decayed below −100 dB or the clip buffer ends.
 */
function pluck(clip: Clip, startSec: number, hz: number, o: Partial<PluckOpts> = {}): void {
  const p = { ...PLUCK_DEFAULTS, ...o };
  const sr = clip.sampleRate;
  // Loop delay = N + 0.5 (averaging filter) + allpass fraction d.
  const period = sr / hz;
  let n = Math.floor(period - 0.5);
  let d = period - 0.5 - n;
  if (d < 0.1) {
    n -= 1;
    d += 1;
  }
  const c = (1 - d) / (1 + d); // first-order allpass coefficient for delay d
  const line = new Float64Array(n);
  const noise = new Noise(p.seed);
  // Excitation: filtered noise burst, combed for pick position.
  const a = p.brightness;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp += a * (noise.next() - lp);
    line[i] = lp;
  }
  const pick = Math.max(1, Math.round(p.pickPos * n));
  for (let i = n - 1; i >= pick; i--) line[i] = line[i]! - line[i - pick]!;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += line[i]!;
  mean /= n;
  for (let i = 0; i < n; i++) line[i] = line[i]! - mean;

  const start = clip.samples(startSec);
  const damp = start + clip.samples(p.duration);
  const out = clip.buf;
  let idx = 0;
  let prev = 0;
  let apX = 0;
  let apY = 0;
  // A sample passes the loss once per period, so per-period loss 1 − 6.91/(T60·hz) decays by ~e^−6.91 (−60 dB)
  // in T60 seconds at any pitch, without calling Math.pow.
  const lossFor = (t60: number) => Math.max(0, 1 - 6.91 / (t60 * hz));
  let loss = lossFor(p.ring);
  let quiet = 0;
  for (let t = start; t < out.length; t++) {
    if (t === damp) loss = lossFor(0.12); // fingers lift: fast fade instead of a click
    const cur = line[idx]!;
    const avg = 0.5 * (cur + prev) * loss;
    prev = cur;
    // allpass: y = c*x + x[-1] - c*y[-1]
    const y = c * avg + apX - c * apY;
    apX = avg;
    apY = y;
    line[idx] = y;
    if (++idx >= n) idx = 0;
    out[t]! += cur * p.gain;
    if ((cur < 0 ? -cur : cur) < 1e-5) {
      if (++quiet > n * 2) break;
    } else quiet = 0;
  }
}

/** Kick drum: a recursive sine oscillator whose pitch falls, with a decaying envelope. */
function kick(clip: Clip, startSec: number, gain: number): void {
  const sr = clip.sampleRate;
  const out = clip.buf;
  const start = clip.samples(startSec);
  const len = clip.samples(0.35);
  let hz = 150;
  const hzEnd = 45;
  const fall = 1 - 30 / sr; // pitch glide per sample
  const decay = 1 - 9 / sr; // amplitude envelope per sample
  let env = 1;
  let phaseSin = 0;
  let phaseCos = 1;
  for (let i = 0; i < len && start + i < out.length; i++) {
    // rotate (cos, sin) by w = 2π·hz/sr, with cos/sin of a small angle from series
    const w = (2 * 3.141592653589793 * hz) / sr;
    const cw = cosSmall(w);
    const sw = cosSmall(w - 1.5707963267948966); // sin(w) = cos(w − π/2), |w − π/2| ≤ π/2
    const s = phaseSin * cw + phaseCos * sw;
    const co = phaseCos * cw - phaseSin * sw;
    phaseSin = s;
    phaseCos = co;
    out[start + i]! += gain * env * s;
    env *= decay;
    hz = hzEnd + (hz - hzEnd) * fall;
  }
}

/** Closed hi-hat: noise through a first-difference highpass, short decay. */
function hat(clip: Clip, startSec: number, gain: number, seed: number): void {
  const sr = clip.sampleRate;
  const out = clip.buf;
  const start = clip.samples(startSec);
  const len = clip.samples(0.06);
  const noise = new Noise(seed);
  const decay = 1 - 80 / sr;
  let env = 1;
  let last = 0;
  for (let i = 0; i < len && start + i < out.length; i++) {
    const x = noise.next();
    out[start + i]! += gain * env * (x - last) * 0.5;
    last = x;
    env *= decay;
  }
}

// ---------------------------------------------------------------------------------------------------------
// The clips. MIDI notes: E2 = 40 (low E string), A2 = 45, D3 = 50, G3 = 55, B3 = 59, E4 = 64.

const RENDERERS: Record<string, (c: Clip) => void> = {
  'guitar-riff': (c) => {
    // 120 BPM, eighth notes (0.25 s), E minor pentatonic, two bars.
    const eighth = 0.25;
    const riff: [step: number, midi: number, len: number, muted?: boolean][] = [
      [0, 40, 1, true],
      [1, 40, 1, true],
      [2, 52, 2],
      [4, 55, 1],
      [5, 57, 1],
      [6, 55, 2],
      [8, 40, 1, true],
      [9, 40, 1, true],
      [10, 50, 2],
      [12, 52, 1],
      [13, 55, 1],
      [14, 52, 2],
    ];
    riff.forEach(([step, midi, len, muted], i) =>
      pluck(c, step * eighth, noteHz(midi), {
        duration: len * eighth - 0.02,
        ring: muted ? 0.25 : 3,
        brightness: muted ? 0.3 : 0.6,
        gain: muted ? 1.2 : 1,
        seed: 101 + i,
      }),
    );
  },

  'guitar-chords': (c) => {
    // Em, C, G, D (open voicings, low to high), each strummed on beats 1 and 3 of a 120 BPM bar (2 s).
    const chords = [
      [40, 47, 52, 55, 59, 64],
      [48, 52, 55, 60, 64],
      [43, 47, 50, 55, 59, 67],
      [50, 57, 62, 66],
    ];
    let seed = 201;
    chords.forEach((notes, ci) => {
      for (const strum of [0, 1]) {
        const t0 = ci * 2 + strum * 1;
        notes.forEach((m, si) =>
          pluck(c, t0 + si * 0.012, noteHz(m), {
            duration: 0.97,
            ring: 4,
            brightness: 0.5,
            gain: strum === 0 ? 0.8 : 0.6,
            pickPos: 0.22,
            seed: seed++,
          }),
        );
      }
    });
  },

  'guitar-note': (c) => {
    pluck(c, 0, noteHz(57), { duration: 1.5, ring: 6, brightness: 0.6, seed: 301 });
  },

  'bass-note': (c) => {
    // E1 (41.2 Hz), round and dark, held for 3 s.
    pluck(c, 0, noteHz(28), { duration: 3, ring: 8, brightness: 0.2, pickPos: 0.3, seed: 401 });
  },

  'drum-beat': (c) => {
    // 120 BPM, one bar of 4/4 in 2 s: kick on 1 and 3, hats on every eighth.
    kick(c, 0, 1);
    kick(c, 1, 1);
    for (let i = 0; i < 8; i++) hat(c, i * 0.25, i % 2 === 0 ? 0.5 : 0.3, 501 + i);
  },
};
