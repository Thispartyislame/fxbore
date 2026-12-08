// Building blocks shared by the two high-gain blocks (dyn.chainsaw and dyn.metal).
// Every instruction is cited to "FX Core Instruction Set" v1.2 (IS), September 2025, by page.
import type { Operand } from '@fxstudio/contracts';
import { ACC, emitScale, isImm, s15, type Emit } from '../shared/fx.ts';

/** dB per octave of amplitude: 20 log10(2). */
export const DB_PER_DOUBLING = 20 * Math.log10(2);

/**
 * Smallest S.15 step, subtracted from every EXP2 input: EXP2 needs a negative S5.26 input (IS p.21, "S must be
 * 1"). In S5.26 units the step is 2^-15 * 32 = 2^-10, so every gain from EXP2 is 2^(-2^-10) = 0.99932 times too
 * small (-0.006 dB). Same value as filter.tilt's guard, copied so this block never depends on another block.
 */
export const EXP2_GUARD = 1 / 32768;

/**
 * The EQ section runs at 1/32 of full scale (-30.1 dB) so that boosts of up to +15 dB in several overlapping
 * bands can never reach the ceiling inside the EQ. 32-bit registers (S.31, IS p.9) leave 26 bits below that.
 * The final SLS ACC32, 5 (IS p.16, saturating) brings it back to full scale after Level.
 */
export const EQ_SHIFT = 5;
/** Each EQ band adds (G - 1) * band at 1/8 scale, then SLS ACC32, 3 (IS p.16): a +15 dB band is G - 1 = 4.62. */
export const BAND_SHIFT = 3;
/** Every EQ band's range: -15 dB to +15 dB at -100% / +100%. */
export const EQ_RANGE_DB = 15;

/** One-pole low-pass coefficient k = 1 - e^(-2 pi f / fs) (the form filter.onepole uses). */
export function lpK(hz: number, fs: number): number {
  return 1 - Math.exp((-2 * Math.PI * Math.min(hz, 0.45 * fs)) / fs);
}

/** Band gain as a ratio for an EQ setting in % (-100..+100). */
export function eqRatio(pct: number): number {
  return Math.pow(10, (EQ_RANGE_DB * Math.max(-100, Math.min(100, pct))) / 100 / 20);
}

/**
 * One-pole low-pass of `src` into the persistent `state`, leaving the result in ACC32:
 * SUBS src, state; MULTRI ACC32, k; ADDS ACC32, state; CPY_CC state, ACC32 (IS p.15, p.21, p.14, p.23).
 */
export function emitLowPass(emit: Emit, src: Operand, state: Operand, k: number): void {
  emit('subs', src, state);
  emit('multri', ACC, { imm: s15(k) });
  emit('adds', ACC, state);
  emit('cpy_cc', state, ACC);
}

/**
 * Gain stage with a controlled gain: ACC32 = sat(src * g * 2^shift), where `g` holds gain / 2^shift (from
 * emitExpGain). MULTRR src, g (IS p.20) then SLS ACC32, shift (IS p.16), which saturates to full scale: the
 * first, hard half of the clipper. With a constant ratio: emitScale (MULTRI / SLS, IS p.21, p.16).
 */
export function emitGain(emit: Emit, src: Operand, gain: Operand | number, shift: number): void {
  if (typeof gain === 'number') {
    emitScale(emit, src, gain);
    return;
  }
  emit('multrr', src, gain);
  emit('sls', ACC, { imm: shift });
}

/**
 * ACC32 = 2^(a * reg + b): MULTRI reg, a / 32; ADDSI ACC32, b / 32 - guard; EXP2 ACC32 (IS p.21, p.15, p.21).
 * EXP2 reads S5.26, so a register holding the fraction v means the exponent 32 v. The caller keeps a * reg + b
 * at or below 0 (EXP2 needs a negative input; the guard makes 0 itself safe).
 */
export function emitExp2(emit: Emit, reg: Operand, a: number, b: number): void {
  emit('multri', reg, { imm: s15(a / 32) });
  emit('addsi', ACC, { imm: s15(b / 32 - EXP2_GUARD) });
  emit('exp2', ACC);
}

/**
 * Soft clip of ACC32 (already held in -1..+1 by a saturating SLS): y = 1.5u - 0.5u^3, smooth at the ceiling
 * (its slope is 0 at u = +-1), computed as y / 2 = u (0.75 - 0.25 u^2) so every immediate fits S.15, then
 * doubled: CPY_CC u, ACC32; MULTRR u, u; MULTRI ACC32, -0.25; ADDSI ACC32, 0.75; MULTRR ACC32, u;
 * SLS ACC32, 1 (IS p.23, p.20, p.21, p.15, p.20, p.16). The same curve as dyn.drive.
 */
export function emitSoftClip(emit: Emit, u: Operand): void {
  emit('cpy_cc', u, ACC);
  emit('multrr', u, u);
  emit('multri', ACC, { imm: -0.25 });
  emit('addsi', ACC, { imm: 0.75 });
  emit('multrr', ACC, u);
  emit('sls', ACC, { imm: 1 });
}

/**
 * The gain an EQ band setting asks for, as the coefficient c = (G - 1) * q / 8 in ACC32 (bound) or as a number
 * (constant). Bound: the register holds the setting / 100 (n in -1..+1) and G = 10^(15 n / 20) = 2^(15 n / 6.02):
 *   emitExp2(n, 15 / 6.02, log2(q) - 3) -> G q / 8; ADDSI ACC32, -q / 8 (IS p.15) -> (G - 1) q / 8.
 * The exponent is at most 15 / 6.02 + log2(q) - 3 = -0.51 + log2(q), so q must stay at or below 1.4.
 */
export function bandCoefficient(emit: Emit, gain: Operand, q: number): number | undefined {
  if (isImm(gain)) return s15(((eqRatio(gain.imm) - 1) * q) / 2 ** BAND_SHIFT);
  emitExp2(emit, gain, EQ_RANGE_DB / DB_PER_DOUBLING, Math.log2(q) - BAND_SHIFT);
  emit('addsi', ACC, { imm: s15(-q / 2 ** BAND_SHIFT) });
  return undefined;
}

/** Whether a band can be left out: a constant setting of exactly 0% (flat). */
export function bandIsFlat(gain: Operand): boolean {
  return isImm(gain) && gain.imm === 0;
}

/**
 * Peaking EQ band on the signal register x (in place): x += (G - 1) * q * bp, with bp the band-pass of a
 * Chamberlin state-variable filter (lp += F bp; hp = x - lp - q bp; bp += F hp). The band uses bp from the
 * LAST sample, before this sample's update: that band-pass is exactly 1 and in phase with x at the centre
 * frequency (q bp_old = F z^-1 q / (1 - z^-1 + F^2 z^-1 / (1 - z^-1) + F q z^-1), which is 1 at
 * F = 2 sin(pi f0 / fs)), so the band reaches exactly the set gain at its centre; with this sample's bp the
 * centre of a cut drifts up (a -15 dB cut at 3 kHz only reached -8 dB there in our float model).
 *   MULTRI bp, F; ADDS ACC32, lp; CPY_CC lp, ACC32                       lp += F bp      (IS p.21, p.14, p.23)
 *   MULTRI bp, -q; ADDS ACC32, x; SUBS ACC32, lp; CPY_CC h, ACC32         h = hp          (IS p.21, p.14, p.15)
 *   c (constant: MULTRI bp, c; bound: bandCoefficient then MULTRR ACC32, bp)              (IS p.21, p.20)
 *   SLS ACC32, 3; ADDS ACC32, x; CPY_CC x, ACC32                         x += (G-1) q bp  (IS p.16, p.14, p.23)
 *   MULTRI h, F (or MULTRR h, F); ADDS ACC32, bp; CPY_CC bp, ACC32       bp += F hp
 * `f` is the coefficient F: a number (MULTRI) or a register (MULTRR).
 */
export function emitPeak(
  emit: Emit,
  x: Operand,
  h: Operand,
  lp: Operand,
  bp: Operand,
  f: Operand | number,
  q: number,
  gain: Operand,
): void {
  const byF = (src: Operand) =>
    typeof f === 'number' ? emit('multri', src, { imm: s15(f) }) : emit('multrr', src, f);
  byF(bp);
  emit('adds', ACC, lp);
  emit('cpy_cc', lp, ACC);
  emit('multri', bp, { imm: s15(-q) });
  emit('adds', ACC, x);
  emit('subs', ACC, lp);
  emit('cpy_cc', h, ACC);
  const c = bandCoefficient(emit, gain, q);
  if (c === undefined) emit('multrr', ACC, bp);
  else emit('multri', bp, { imm: c });
  emit('sls', ACC, { imm: BAND_SHIFT });
  emit('adds', ACC, x);
  emit('cpy_cc', x, ACC);
  byF(h);
  emit('adds', ACC, bp);
  emit('cpy_cc', bp, ACC);
}

/** Lowest band gain, as a ratio: -15 dB. */
export const EQ_MIN_RATIO = Math.pow(10, -EQ_RANGE_DB / 20);

/**
 * Where a shelf's split sits for a band gain G. A first-order shelf that boosts by G with its split at f has a
 * mirror image that cuts by 1/G: for the low shelf its split moves UP to f / G, for the high shelf DOWN to f G
 * ((s + w) / (s + w / G) and G (s + w) / (s + G w): the inverses of the boosts). Without this a -15 dB low shelf
 * at 120 Hz cut only 3.7 dB at 100 Hz in the emulator while the +15 dB one boosted 12.8 dB there.
 */
export function shelfSplitHz(mode: 'low' | 'high', hz: number, ratio: number): number {
  if (ratio >= 1) return hz;
  return mode === 'low' ? hz / ratio : hz * ratio;
}

/**
 * Shelf band on x (in place), split by a one-pole low-pass `s` (emitLowPass) whose corner follows shelfSplitHz:
 *   low shelf  x += (G - 1) * lp           (exactly G at 0 Hz)
 *   high shelf x += (G - 1) * (x - lp)     (G well above the corner; the one-pole never fully reaches 0 at half
 *                                           the sample rate, so the top plateau falls a little short)
 * Constant: k = lpK(split) as an immediate; MULTRI band, c.
 * Bound (register n = setting / 100): the split coefficient comes first, into h:
 *   NEG n; CPY_CC h, ACC32; SRA ACC32, 31; INV ACC32; AND ACC32, h      m = max(-n, 0)  (IS p.21, p.23, p.17, p.30)
 *   low:  emitExp2(m, b, -b); MULTRI ACC32, kCut     k = kCut 2^(b (m - 1))
 *   high: emitExp2(m, -b, 0); MULTRI ACC32, k0       k = k0 2^(-b m)
 *   CPY_CC h, ACC32, with k0 = lpK(f), kCut = lpK(split at -15 dB) and b = |log2(kCut / k0)|, so k is exact at
 *   0% and up (k0) and at -100% (kCut). In between k moves in proportion to 1 / G or G, which is only close to
 *   lpK(split); the audio tests measure the difference from the constant settings (APPROXIMATE).
 *   The one-pole then uses MULTRR ACC32, h (SUBS x, s; MULTRR ACC32, h; ADDS ACC32, s; CPY_CC s, ACC32).
 *   Then bandCoefficient into ACC32 and (high) CPY_CC h, ACC32; SUBS x, s; MULTRR ACC32, h, or (low)
 *   MULTRR ACC32, s.
 * Then SLS ACC32, 3; ADDS ACC32, x; CPY_CC x, ACC32 (IS p.21, p.23, p.15, p.20, p.16, p.14).
 */
export function emitShelf(
  emit: Emit,
  mode: 'low' | 'high',
  x: Operand,
  h: Operand,
  s: Operand,
  hz: number,
  fs: number,
  gain: Operand,
): void {
  if (isImm(gain)) {
    emitLowPass(emit, x, s, lpK(shelfSplitHz(mode, hz, eqRatio(gain.imm)), fs));
    const c = bandCoefficient(emit, gain, 1)!;
    if (mode === 'high') emit('subs', x, s);
    emit('multri', mode === 'high' ? ACC : s, { imm: c });
  } else {
    const k0 = lpK(hz, fs);
    const kCut = lpK(shelfSplitHz(mode, hz, EQ_MIN_RATIO), fs);
    const b = Math.abs(Math.log2(kCut / k0));
    emit('neg', gain);
    emit('cpy_cc', h, ACC);
    emit('sra', ACC, { imm: 31 });
    emit('inv', ACC);
    emit('and', ACC, h);
    if (mode === 'low') {
      emitExp2(emit, ACC, b, -b);
      emit('multri', ACC, { imm: s15(kCut) });
    } else {
      emitExp2(emit, ACC, -b, 0);
      emit('multri', ACC, { imm: s15(k0) });
    }
    emit('cpy_cc', h, ACC);
    emit('subs', x, s);
    emit('multrr', ACC, h);
    emit('adds', ACC, s);
    emit('cpy_cc', s, ACC);
    bandCoefficient(emit, gain, 1);
    if (mode === 'high') {
      emit('cpy_cc', h, ACC);
      emit('subs', x, s);
      emit('multrr', ACC, h);
    } else {
      emit('multrr', ACC, s);
    }
  }
  emit('sls', ACC, { imm: BAND_SHIFT });
  emit('adds', ACC, x);
  emit('cpy_cc', x, ACC);
}

/**
 * Drive for both clipping stages from one setting (%), with the per-stage gain in dB = lo + span * d.
 * Constant: returns the per-stage ratio (emitGain uses emitScale). Bound (register d = setting / 100): computes
 * g = gain / 2^shift once with emitExp2 and CPY_CC g, ACC32 (IS p.23), returns g.
 */
export function emitDrive(
  emit: Emit,
  drive: Operand,
  g: () => Operand,
  lo: number,
  span: number,
  shift: number,
): Operand | number {
  if (isImm(drive)) {
    const d = Math.max(0, Math.min(100, drive.imm)) / 100;
    return Math.pow(10, (lo + span * d) / 20);
  }
  const reg = g();
  emitExp2(emit, drive, span / DB_PER_DOUBLING, lo / DB_PER_DOUBLING - shift);
  emit('cpy_cc', reg, ACC);
  return reg;
}

/** Smallest shift n with 2^n >= the largest per-stage gain, so emitExp2's exponent stays at or below 0. */
export function driveShift(maxDb: number): number {
  return Math.max(1, Math.ceil(maxDb / DB_PER_DOUBLING - 1e-9));
}

/**
 * Level and the way back to full scale: `x` holds the EQ output at 1/2^EQ_SHIFT.
 * Constant: emitScale(x, level * 2^EQ_SHIFT) (MULTRI / SLS, IS p.21, p.16). Bound (ratio register, at most
 * 0 dB): MULTRR x, level; SLS ACC32, 5 (IS p.20, p.16). SLS saturates, so the very end clips cleanly at full
 * scale if Level is too high for the EQ boosts. Result in ACC32.
 */
export function emitLevel(emit: Emit, x: Operand, level: Operand): void {
  if (isImm(level)) emitScale(emit, x, level.imm * 2 ** EQ_SHIFT);
  else {
    emit('multrr', x, level);
    emit('sls', ACC, { imm: EQ_SHIFT });
  }
}
