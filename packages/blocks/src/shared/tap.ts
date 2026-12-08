// Tap tempo for settings (ADR-023): a time follows the tapped time P, a rate (Hz) makes one cycle per tap (1/P),
// both clamped to the setting's range. Every instruction is cited to "FX Core Instruction Set" v1.2 (IS) by page;
// the tap counter is IS p.47-48 ("Tap Tempo Operation") and DS_V1 p.17 (block 11).
import type { Operand } from '@fxstudio/contracts';
import { s15Encoded } from './bound.ts';
import { ACC, msToSamples, type Emit } from './fx.ts';

/** control.tap's Longest time range in ms. 20 s is the slowest rate a setting has (0.05 Hz, one cycle per tap). */
export const TAP_LONGEST_MIN_MS = 50;
export const TAP_LONGEST_MAX_MS = 20000;
/** control.tap's default Longest time: 2 s, so a tempo down to 30 taps a minute counts. */
export const TAP_LONGEST_DEFAULT_MS = 2000;

/**
 * MAXTEMPO (SFR 44, IS p.41: 32 bits, R/W, settable): taps further apart than this many samples start over
 * (IS p.48; DS_V1 p.17). 32767 is what the official assembler writes into the program header when a program sets
 * nothing (header SFR word 7, docs/FXCORE_FACTS.md, from the golden files): 0.68 s at 48 kHz, 0.34 s at 96 kHz.
 */
export const MAXTEMPO_HEADER_DEFAULT = 32767;
/** The largest count a 32-bit MAXTEMPO can hold that our code also handles (the tap block's shift needs D < 2^30). */
export const TAP_SAMPLES_LIMIT = 2 ** 30;
/** An LED blinking with the tap tempo follows taps up to 2 s apart (30 beats a minute). */
export const TAP_LED_LONGEST_MS = 2000;

/**
 * How taps further apart than a tap user's longest time are treated: up to twice that time they still count (and
 * read as the longest time, so the setting stops at its end), beyond that the chip starts over (MAXTEMPO).
 */
export const TAP_TIMEOUT_FACTOR = 2;

/** The S.15 immediate that the official assembler turns into round(v * 32768) (it truncates, ADR-012). */
export function s15Nearest(v: number): number {
  const k = Math.max(-32768, Math.min(32766, Math.round(v * 32768)));
  return (k + 0.5) / 32768;
}

/**
 * How control.tap turns TAPTEMPO (T, samples) into its 0..1 output x = min(1, T / D):
 *   CPY_CS ACC32, TAPTEMPO (IS p.23); SLS ACC32, shift (IS p.16); emitScale by `factor`; CPY_CC out, ACC32.
 * shift = 16 for D <= 32768 samples (as before; factor = 32768 / D), else 31 - ceil(log2 D) so T * 2^shift stays
 * below 2^31 up to D (factor = 2^ceil(log2 D) / D, 1..2). `perSample` is x per sample of T as the code computes
 * it, with the S.15 immediate as the assembler encodes it, so a user of x can undo the scale exactly.
 */
export interface TapScale {
  dSamples: number;
  shift: number;
  factor: number;
  perSample: number;
}

export function tapScale(rangeMs: number, fs: number): TapScale {
  const d = Math.min(TAP_SAMPLES_LIMIT, msToSamples(rangeMs, fs));
  const shift = d <= 32768 ? 16 : 31 - Math.ceil(Math.log2(d));
  const factor = 2 ** (31 - shift) / d;
  return { dSamples: d, shift, factor, perSample: (2 ** shift / 2 ** 31) * scaleAsEncoded(factor) };
}

/** The factor emitScale (fx.ts) really multiplies by, with its S.15 immediate as the assembler encodes it. */
function scaleAsEncoded(factor: number): number {
  if (factor === 1) return 1;
  if (factor >= -1 && factor < 1) return s15Encoded(factor);
  const n = Math.min(31, Math.max(1, Math.ceil(Math.log2(Math.abs(factor)) + 1e-12)));
  return s15Encoded(factor / 2 ** n) * 2 ** n;
}

/**
 * ACC32 += c (c in -2..1), exact to one S.31 LSB, saturating only in the ADDSI steps:
 *   ADDSI ACC32, -1.0 while c < -1   (IS p.15; -1.0 is exact in S.15, IS p.11)
 *   ADDSI ACC32, k / 32768           (IS p.15)  k = c rounded to S.15
 *   ADDI ACC32, r                    (IS p.14)  the rest, a signed 16-bit count of S.31 LSBs (modulo; ACC32 is
 *                                               never near full scale here); left out when 0
 * Returns the number of instructions.
 */
export function emitAddConst(emit: Emit, c: number): number {
  let n = 0;
  let tgt = Math.round(c * 2 ** 31);
  while (tgt < -(2 ** 31)) {
    emit('addsi', ACC, { imm: -1 });
    tgt += 2 ** 31;
    n++;
  }
  let k = Math.round(tgt / 65536);
  if (k > 32767) k = 32767;
  let r = tgt - k * 65536;
  if (r > 32767) {
    k += 1;
    r -= 65536;
  }
  if (r < -32768) {
    k -= 1;
    r += 65536;
  }
  if (k !== 0) {
    // The assembler truncates (v * (2^31 - 1)) >> 16 (ADR-012): half a step up lands on k.
    emit('addsi', ACC, { imm: (k + 0.5) / 32768 });
    n++;
  }
  if (r !== 0) {
    emit('addi', ACC, { imm: r });
    n++;
  }
  return n;
}

/**
 * ACC32 = max(ACC32, m) for 0 <= ACC32 < 1 and m on the S.15 grid (0 <= m < 1), with saturating adds only:
 *   ADDSI -m; ADDSI -1.0 (saturates at -1.0 exactly when ACC32 < m); ADDSI 0.5; ADDSI 0.5 + m (IS p.15)
 * 4 instructions (5 when 0.5 + m does not fit in S.15).
 */
function emitAtLeast(emit: Emit, m: number): void {
  emit('addsi', ACC, { imm: -m });
  emit('addsi', ACC, { imm: -1 });
  emit('addsi', ACC, { imm: s15Nearest(0.5) });
  if (0.5 + m < 1) emit('addsi', ACC, { imm: s15Nearest(0.5 + m) });
  else {
    emit('addsi', ACC, { imm: s15Nearest(0.5) });
    emit('addsi', ACC, { imm: s15Nearest(m) });
  }
}

export interface TapRange {
  /** x per sample of tap period (TapScale.perSample of the tap block feeding the setting). */
  perSample: number;
  fs: number;
  /** What a normalized 1.0 of the setting is in its units (paramScale: ms or Hz). */
  scale: number;
  /** The setting's range, normalized (value / scale), 0 <= lo <= hi. */
  lo: number;
  hi: number;
}

/**
 * A time that follows the tap tempo (ADR-023): value = P, the time between the last two taps, clamped to the
 * setting's range. `x` is the tap block's output (T * perSample). The normalized value is x * F with
 * F = 1000 / (perSample * fs * scale):
 *   MULTRI x, F * 2^j; [SRA ACC32, j]      (IS p.21, p.17)  for F < 0.98, j so that F * 2^j keeps 15 bits
 *   or MULTRI x, F / 2^n; SLS ACC32, n     (IS p.21, p.16)  for larger F (saturating at full scale)
 *   at least lo: 4 ADDSI (emitAtLeast)     before any taps T = 0, so the setting starts at its shortest
 *   at most hi: ADDSI 1 - hi (saturates); ADDSI -(1 - hi)   (IS p.15) only when x * F can pass hi
 *   CPY_CC dst, ACC32                      (IS p.23)
 * lo is rounded up and hi down to the S.15 grid (half a step of 2^-15 of the setting's top at most).
 */
export function emitTapTime(emit: Emit, x: Operand, dst: Operand, r: TapRange): void {
  const F = 1000 / (r.perSample * r.fs * r.scale);
  if (F < 0.98) {
    let j = 0;
    while (j < 30 && F * 2 ** (j + 1) < 0.98) j++;
    emit('multri', x, { imm: s15Nearest(F * 2 ** j) });
    if (j > 0) emit('sra', ACC, { imm: j });
  } else {
    const n = Math.min(31, Math.max(1, Math.ceil(Math.log2(F) + 1e-12)));
    emit('multri', x, { imm: s15Nearest(F / 2 ** n) });
    emit('sls', ACC, { imm: n });
  }
  const lo = Math.ceil(r.lo * 32768) / 32768;
  if (lo > 0) emitAtLeast(emit, lo);
  const hi = Math.floor(r.hi * 32768) / 32768;
  if (F > hi && hi < 1) {
    emit('addsi', ACC, { imm: s15Nearest(1 - hi) });
    emit('addsi', ACC, { imm: -(1 - hi) });
  }
  emit('cpy_cc', dst, ACC);
}

/**
 * A rate (Hz) that follows the tap tempo (ADR-023): one cycle per tap, value = 1/P, clamped to the setting's
 * range, so tapping faster makes it faster. With x = T * perSample the normalized rate is n = K / x,
 * K = fs * perSample / scale. A divide is 2^(-log2): LOG2 and EXP2 (IS p.21), in S5.26 (log2 / 32):
 *   ADDI x, -1; SRA ACC32, 31; SR ACC32, 1; OR ACC32, x   (IS p.14, p.17, p.17, p.30)
 *                         x, or 0x7FFFFFFF when x = 0 (before any taps): no taps yet reads as the slowest rate
 *   LOG2 ACC32            (IS p.21)  L = log2(x) / 32, -31/32 <= L < 0
 *   NEG ACC32             (IS p.21)  u = -L, so n = K * 2^(32 u)
 *   [at least d: emitAtLeast, 4 ADDSI]  only when the tap block's Longest time is longer than the slowest
 *                         rate's cycle (a wired Tap Tempo block); d = log2(lo / K) / 32: at least lo
 *   [ADDSI 1 - e]         (IS p.15)  saturates when u passes e = log2(hi / K) / 32: at most hi
 *   emitAddConst          log2(K) / 32 (- (1 - e)) - 1 LSB: the constant, exact to one S.31 LSB; the LSB
 *                         keeps EXP2's input negative ("S must be 1", IS p.21)
 *   EXP2 ACC32            (IS p.21)  n
 *   CPY_CC dst, ACC32     (IS p.23)
 * The clamp points are rounded to the S.15 grid in the log domain (at most 2^-15 * 32 = 2^-10 doublings, 0.07%,
 * toward the inside of the range); between them the rate is exact to the emulator's LOG2/EXP2 (the chip's
 * rounding of LOG2/EXP2 is UNVERIFIED, STATUS question 3).
 */
export function emitTapRate(emit: Emit, x: Operand, dst: Operand, r: TapRange): void {
  const K = (r.fs * r.perSample) / r.scale;
  emit('addi', x, { imm: -1 });
  emit('sra', ACC, { imm: 31 });
  emit('sr', ACC, { imm: 1 });
  emit('or', ACC, x);
  emit('log2', ACC);
  emit('neg', ACC);
  const uMax = 31 / 32;
  let d = 0;
  if (r.lo > K) {
    d = Math.min(uMax, Math.ceil((Math.log2(r.lo / K) / 32) * 32768) / 32768);
    emitAtLeast(emit, d);
  }
  let c = Math.log2(K) / 32 - 2 ** -31;
  const e = Math.floor((Math.log2(Math.max(r.hi, 1e-9) / K) / 32) * 32768) / 32768;
  if (e < uMax) {
    const ee = Math.max(e, 1 / 32768);
    emit('addsi', ACC, { imm: s15Nearest(1 - ee) });
    c -= 1 - ee;
  }
  emitAddConst(emit, c);
  emit('exp2', ACC);
  emit('cpy_cc', dst, ACC);
}

/**
 * MAXTEMPO = samples, every sample (the program header can't hold it yet: our compiler presets only declared
 * symbols, so the write is code):
 *   WRDLD ACC32, samples >> 16; ORI ACC32, samples & 0xFFFF   (IS p.28: "WRDLD ... followed by an ORI ... can be
 *                                                              used to load a 32-bit immediate value into ACC32")
 *   CPY_SC MAXTEMPO, ACC32                                    (IS p.24; MAXTEMPO is R/W, IS p.41)
 * Whether the chip's tap counter really counts past 16 bits is UNVERIFIED (IS p.41 lists MAXTEMPO and TAPTEMPO as
 * 32-bit registers; no document gives the counter's width).
 */
export function emitMaxTempo(emit: Emit, samples: number): void {
  const v = Math.max(0, Math.min(2 ** 31 - 1, Math.round(samples)));
  emit('wrdld', ACC, { imm: Math.floor(v / 65536) });
  emit('ori', ACC, { imm: v % 65536 });
  emit('cpy_sc', { phys: 'MAXTEMPO' }, ACC);
}
