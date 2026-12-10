// Helpers for params that follow a pot, a switch or another control at runtime ("everything is tweakable",
// brief §4.2). Every instruction is cited to "FX Core Instruction Set" v1.2 (IS) by page. Research and the
// per-param table: packages/blocks/BINDABILITY.md.
import type { CodegenContext, Operand, ParamDef } from '@fxstudio/contracts';
import {
  ACC,
  dbToRatio,
  emitShape,
  isImm,
  msToSamples,
  paramScale,
  s15,
  type Emit,
  type Shape,
} from './fx.ts';

/**
 * Bound dB params normally reach codegen as a linear ratio 10^(dB/20), which a register can only hold up to
 * 1.0, so they can only turn the sound down (BOUND_GAIN_CAPPED). The params listed here are boosts (Makeup,
 * Drive, ...) and reach codegen instead as dB / max(|min|, |max|) in -1..1 ("dB level"); their codegen turns
 * that into a gain with EXP2 (see emitDbExponent). Keyed `${blockType}.${paramId}`.
 */
const DB_LEVEL = new Set<string>();

/** Mark `${type}.${param}` as a dB-level param (see DB_LEVEL). Called by block modules at load time. */
export function boundAsDbLevel(type: string, param: string): void {
  DB_LEVEL.add(`${type}.${param}`);
}

export function isDbLevel(type: string, p: ParamDef): boolean {
  return p.unit === 'dB' && DB_LEVEL.has(`${type}.${p.id}`);
}

/** Number of choices of an enum (options) or bool (2) param; 0 for numbers. */
export function choiceCount(p: ParamDef): number {
  if (p.kind === 'bool') return 2;
  if (p.kind === 'enum') return Math.max(2, p.options?.length ?? 0);
  return 0;
}

/**
 * The engineering range a new binding of `p` starts with. Numbers: the param range, except ratio-dB params
 * stop at 0 dB (a bound ratio can't exceed 1.0). Choices: option index 0 .. count-1 (bool: 0 = off, 1 = on).
 */
export function boundRange(type: string, p: ParamDef): { min: number; max: number } {
  const n = choiceCount(p);
  if (n) return { min: 0, max: n - 1 };
  const min = p.min ?? 0;
  let max = p.max ?? 1;
  if (p.unit === 'dB' && !isDbLevel(type, p)) max = Math.min(max, 0);
  return { min, max: Math.max(min, max) };
}

/**
 * Engineering value -> the NORMALIZED value a bound param's register holds (lowering applies the binding shape
 * with these). Clamped to the param's range first.
 * - choices (enum, bool): option index / (count - 1), so 0..1 across the options (zones, see emitZones);
 * - dB level (DB_LEVEL): dB / max(|min|, |max|);
 * - other dB: the linear ratio 10^(dB/20);
 * - %: value / 100; anything else: value / max(|min|, |max|) (paramScale).
 */
export function normalizeBound(type: string, p: ParamDef, v: number): number {
  const n = choiceCount(p);
  if (n) return Math.min(n - 1, Math.max(0, v)) / (n - 1);
  let x = v;
  if (p.min !== undefined && x < p.min) x = p.min;
  if (p.max !== undefined && x > p.max) x = p.max;
  if (p.unit === 'dB') {
    return isDbLevel(type, p) ? x / Math.max(Math.abs(p.min ?? 0), Math.abs(p.max ?? 1)) : dbToRatio(x);
  }
  return x / paramScale(p);
}

/** Params of `def` that are bound in a fake/real run: codegen sees them as registers, not `{ imm }`. */
export function isBound(o: Operand): boolean {
  return !('imm' in o);
}

/**
 * Smallest S.15 step, subtracted from every EXP2 input: EXP2 needs a negative S5.26 input (IS p.21, "S must be
 * 1"). In S5.26 units the step is 2^-15 * 32 = 2^-10 doublings, so results come out 2^(-2^-10) = 0.99932 times
 * too small (-0.006 dB).
 */
export const EXP2_GUARD = 1 / 32768;
/** 2^(-2^-10): the factor EXP2_GUARD costs. */
export const EXP2_GUARD_FACTOR = Math.pow(2, -EXP2_GUARD * 32);

/**
 * One-pole smoothing step for a time that follows a control (approach (b) in BINDABILITY.md).
 * `a` is the bound register: time / tMax (0 < a <= 1); `nMax` = tMax in samples. The exact step is
 * k = 1 - e^(-1/N) for N = a * nMax samples; this computes k ~= 1 / (N + 0.5), which differs from it by
 * x^2/12 relative (x = 1/N): 0.015% at N = 24 (0.5 ms at 48 kHz), less for longer times.
 *   ADDSI a, 0.5/nMax        a + 0.5/nMax = (N + 0.5) / nMax                  (IS p.15; skipped if < 2^-16)
 *   LOG2 ACC32               log2((N + 0.5) / nMax) / 32, S5.26               (IS p.21)
 *   NEG ACC32                                                                  (IS p.21)
 *   ADDSI ACC32, -log2(nMax)/32 - guard    -log2(N + 0.5) / 32 - guard (< 0)   (IS p.15)
 *   EXP2 ACC32               ACC32 = 2^-log2(N + 0.5) = 1 / (N + 0.5)          (IS p.21)
 * 5 instructions, no registers. The S.15 rounding of -log2(nMax)/32 moves k by at most 0.03%, the guard by
 * -0.07%. Results depend on the chip's LOG2/EXP2 rounding, which is UNVERIFIED (STATUS question 3).
 */
export function emitTimeStep(emit: Emit, a: Operand, nMax: number): void {
  const half = 0.5 / nMax;
  if (half >= 1 / 65536) {
    emit('addsi', a, { imm: half });
    emit('log2', ACC);
  } else {
    emit('log2', a);
  }
  emit('neg', ACC);
  emit('addsi', ACC, { imm: s15(-Math.log2(nMax) / 32 - EXP2_GUARD) });
  emit('exp2', ACC);
}

/** One-pole step for a time constant of `ms` (the constant path): 1 - e^(-1000 / (ms * fs)). */
export function timeStep(ms: number, fs: number): number {
  return 1 - Math.exp(-1000 / (ms * fs));
}

/** Doublings per dB: a gain of g dB is 2^(g / DB_PER_DOUBLING). */
export const DB_PER_DOUBLING = 20 * Math.log10(2);

/**
 * ACC32 = the S5.26 exponent of a dB-level register, i.e. (dB / DB_PER_DOUBLING) / 32, for `m` = dB / dbScale.
 *   MULTRI m, dbScale / DB_PER_DOUBLING / 32          (IS p.21)
 * Callers add it to other exponents, subtract a headroom of `shift` doublings, EXP2 (negative input) and shift
 * back up with the saturating SLS (IS p.16).
 */
export function emitDbExponent(emit: Emit, m: Operand, dbScale: number): void {
  emit('multri', m, { imm: s15(dbScale / DB_PER_DOUBLING / 32) });
}

/** Whole doublings of headroom an EXP2 gain of up to `maxDb` needs: ceil(maxDb / 6.02), at least 0. */
export function headroomShift(maxDb: number): number {
  return Math.max(0, Math.ceil(maxDb / DB_PER_DOUBLING - 1e-9));
}

/**
 * ACC32 = src * 10^(dB/20) for a dB-level register `m` (dB = m * dbScale, at most maxDb), saturating at full
 * scale like emitScale. `tmp` is a scratch core register.
 *   MULTRI m, dbScale/6.02/32 ; ADDSI ACC32, -shift/32 - guard ; EXP2 ACC32   gain / 2^shift      (IS p.21, p.15)
 *   MULTRR ACC32, src ; SLS ACC32, shift                                     x gain, saturated   (IS p.20, p.16)
 * 5 instructions (4 when shift = 0). Gain is 0.99932 times the setting (-0.006 dB, EXP2_GUARD).
 * `trimDb` (0 or less) is a fixed gain change folded into the ADDSI at no cost (ADR-030: the soft clippers' input
 * is turned down by their small-signal slope, so Level means what it says).
 */
export function emitDbGain(
  emit: Emit,
  src: Operand,
  m: Operand,
  dbScale: number,
  maxDb: number,
  trimDb = 0,
): void {
  const shift = headroomShift(maxDb);
  emitDbExponent(emit, m, dbScale);
  emit('addsi', ACC, { imm: s15(-shift / 32 - EXP2_GUARD + Math.min(0, trimDb) / DB_PER_DOUBLING / 32) });
  emit('exp2', ACC);
  emit('multrr', ACC, src);
  if (shift > 0) emit('sls', ACC, { imm: shift });
}

/** Hysteresis around each zone boundary, as a fraction of the control's travel (+-1/64 = 1.6%). */
export const ZONE_HYSTERESIS = 1 / 64;

/**
 * A choice that follows a control (approach (c) in BINDABILITY.md). The control `c` (0..1: a pot, a switch
 * (0 or full), an LFO...) is split into `n` equal zones; zone z covers [z/n, (z+1)/n). For each boundary
 * k = 1..n-1 a persistent register `below_k` holds all ones while the choice is below option k, else 0.
 * Each boundary has its own hysteresis: once crossed, the control must come back ZONE_HYSTERESIS past it to
 * cross again, so a pot resting on a boundary does not flicker between two choices:
 *   SR below_k, 6          2^-5 (= 2h) when below, 0 when not     (IS p.17: logical shift of all ones)
 *   SUBS c, ACC32          c - 2h * below                         (IS p.15)
 *   ADDSI ACC32, -(k/n - h)                                       (IS p.15)
 *   SRA ACC32, 31          all ones if negative                   (IS p.17)
 *   CPY_CC below_k, ACC32                                         (IS p.23)
 * i.e. below_k becomes set when c < k/n - h and clears when c >= k/n + h. 5 instructions and one core register
 * per boundary. The registers start at 0 (header preset), so the first sample settles the choice.
 */
export function emitZones(ctx: CodegenContext, emit: Emit, c: Operand, n: number, local = 'zone'): Operand[] {
  const h = ZONE_HYSTERESIS;
  const masks: Operand[] = [];
  for (let k = 1; k < n; k++) {
    const below = ctx.alloc(`${local}${k}`, { cls: 'coreReg', lifetime: 'persistent' });
    ctx.preset(below, 0, 'S.31');
    emit('sr', below, { imm: 6 });
    emit('subs', c, ACC);
    emit('addsi', ACC, { imm: s15(-(k / n - h)) });
    emit('sra', ACC, { imm: 31 });
    emit('cpy_cc', below, ACC);
    masks.push(below);
  }
  return masks;
}

/**
 * ACC32 = below ? lowChoice : highChoice, bit-exact, for a mask register (all ones or 0) from emitZones:
 *   XOR low, high ; AND ACC32, below ; XOR ACC32, high      (IS p.31, p.30)
 * 3 instructions. `high` must be a register other than ACC32 (ACC32 may hold `low`).
 */
export function emitPick(emit: Emit, below: Operand, low: Operand, high: Operand): void {
  emit('xor', low, high);
  emit('and', ACC, below);
  emit('xor', ACC, high);
}

/**
 * The constant choice of an enum/bool param as an index into `values` (the options in their order; for a bool
 * [false, true]), or undefined when the param is bound. An unknown value reads as option 0.
 */
export function choiceIndex(
  ctx: CodegenContext,
  id: string,
  values: ReadonlyArray<string | boolean>,
): number | undefined {
  const v = ctx.paramValue(id);
  if (v === undefined) return undefined;
  return Math.max(0, values.indexOf(v as string | boolean));
}

/**
 * Least-squares polynomial (degree `deg`) of g(x) = fn(x) / x over [x0, x1], on 64 Chebyshev nodes, so that
 * fn(x) ~= x * poly(x). Fitting fn / x keeps the relative error small where fn is small (low cutoffs).
 * Deterministic: plain IEEE arithmetic in a fixed order. Coefficients lowest power first.
 */
export function fitScaled(fn: (x: number) => number, x0: number, x1: number, deg: number): number[] {
  const nodes = Array.from({ length: 64 }, (_, i) => {
    const t = Math.cos((Math.PI * (i + 0.5)) / 64);
    return x0 + ((x1 - x0) * (t + 1)) / 2;
  });
  const m = deg + 1;
  const a = Array.from({ length: m }, () => Array<number>(m + 1).fill(0));
  for (const x of nodes) {
    const g = fn(x) / x;
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) a[r]![c]! += x ** (r + c);
      a[r]![m]! += g * x ** r;
    }
  }
  // Gauss-Jordan elimination with partial pivoting.
  for (let col = 0; col < m; col++) {
    let piv = col;
    for (let r = col + 1; r < m; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[piv]![col]!)) piv = r;
    [a[col], a[piv]] = [a[piv]!, a[col]!];
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const f = a[r]![col]! / a[col]![col]!;
      for (let c = col; c <= m; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return a.map((row, i) => row[m]! / row[i]!);
}

/** A fitted runtime mapping: coefficients divided by 2^shift so every S.15 immediate and Horner partial fits. */
export interface ScaledPoly {
  /** Coefficients / 2^shift, lowest power first. */
  coef: number[];
  /** > 0: SLS by shift at the end; < 0: SRA by -shift (small results keep more S.15 precision that way). */
  shift: number;
}

/** What the official assembler makes of an S.15 immediate v: truncate(v * (2^31 - 1)) >> 16 (A1, ADR-012). */
export function q15(v: number): number {
  return Math.floor(Math.trunc(s15(v) * (2 ** 31 - 1)) / 65536) / 32768;
}

/**
 * Plan fn(x) ~= x * poly(x) for emitScaledPoly: the smallest power-of-two scale (2^-8 .. 2^7) that keeps every
 * coefficient and every Horner partial (checked on a grid of 201 points) within -0.98..0.98, so the
 * coefficients are as large as possible and S.15 rounding costs least.
 */
export function planScaledPoly(fn: (x: number) => number, x0: number, x1: number, deg = 3): ScaledPoly {
  const c = fitScaled(fn, x0, x1, deg);
  for (let shift = -8; shift < 8; shift++) {
    const s = 2 ** shift;
    const coef = c.map((v) => v / s);
    if (coef.some((v) => Math.abs(v) > 0.98)) continue;
    let ok = true;
    for (let i = 0; i <= 200 && ok; i++) {
      const x = x0 + ((x1 - x0) * i) / 200;
      let acc = coef[deg]! * x;
      for (let j = deg - 1; j >= 0; j--) {
        acc += coef[j]!;
        if (Math.abs(acc) > 0.98) ok = false;
        acc *= x;
      }
    }
    if (ok) return { coef, shift };
  }
  throw new Error('planScaledPoly: no scale fits');
}

/** What emitScaledPoly computes (in exact arithmetic, S.15-rounded coefficients aside) at x. */
export function evalScaledPoly(p: ScaledPoly, x: number): number {
  let acc = 0;
  for (let j = p.coef.length - 1; j >= 0; j--) acc = acc * x + q15(p.coef[j]!);
  return acc * x * 2 ** p.shift;
}

/**
 * ACC32 = x * poly(x) (approach (b) in BINDABILITY.md), Horner from the highest power:
 *   MULTRI x, c_d; ADDSI ACC32, c_(d-1); MULTRR ACC32, x; ... ADDSI ACC32, c_0   (IS p.21, p.15, p.20)
 *   MULTRR ACC32, x; SLS ACC32, shift or SRA ACC32, -shift                     (IS p.20, p.16, p.17)
 * Degree 3: 8 instructions (7 without a shift), no registers.
 */
export function emitScaledPoly(emit: Emit, x: Operand, p: ScaledPoly): void {
  const d = p.coef.length - 1;
  emit('multri', x, { imm: s15(p.coef[d]!) });
  for (let j = d - 1; j >= 0; j--) {
    emit('addsi', ACC, { imm: s15(p.coef[j]!) });
    emit('multrr', ACC, x);
  }
  if (p.shift > 0) emit('sls', ACC, { imm: p.shift });
  else if (p.shift < 0) emit('sra', ACC, { imm: -p.shift });
}

/**
 * Pick between option registers with the masks from emitZones, as a balanced tree of emitPick (3 instructions
 * per pick, plus a CPY_CC into a temporary register below the top). Result in ACC32. `opts` must be registers
 * other than ACC32. `scratch[i]` marks option registers that may be overwritten: a pick below the top stores
 * its result in its own high option when that one is scratch, instead of a new temporary register.
 */
export function emitChoose(
  ctx: CodegenContext,
  emit: Emit,
  masks: Operand[],
  opts: Operand[],
  scratch: boolean[] = [],
  local = 'pick',
): void {
  let temps = 0;
  const go = (lo: number, hi: number, top: boolean): Operand => {
    if (hi - lo === 1) return opts[lo]!;
    const mid = (lo + hi) >> 1;
    const a = go(lo, mid, false);
    const b = go(mid, hi, false);
    emitPick(emit, masks[mid - 1]!, a, b);
    if (top) return ACC;
    const t =
      hi - mid === 1 && scratch[mid]
        ? b
        : ctx.alloc(`${local}${temps++}`, { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', t, ACC);
    return t;
  };
  go(0, opts.length, true);
}

/**
 * CHR's depth for a depth param in ms (IS p.37: R15[30:16] = depth in samples, R15[31] = 0, less than the line
 * length). Constant: WRDLD R15, D (IS p.28); the line holds D + 2 words, as before. On a control (register d =
 * ms / maxMs, from normalizeBound), with D = d * Dmax:
 *   MULTRI d, 2 Dmax / 32768   ACC32 = 2D in bits 31:17 (2D, not D, so that half a sample is one S.15 step) (IS p.21)
 *   ADDSI ACC32, 1 / 32768     + half a sample, so the next step rounds to the nearest sample           (IS p.15)
 *   SR ACC32, 17; SL ACC32, 16 the whole samples into bits 30:16, bits 15:0 cleared (their use by CHR is
 *                              not described)                                                        (IS p.17)
 *   CPY_CC R15, ACC32                                                                               (IS p.23)
 * so the depth is d * Dmax rounded to the nearest sample, as a fixed depth is (at most Dmax, as d < 1). The
 * assembler truncates immediates (q15, ADR-012), so both are written half an S.15 step above their value.
 * Needs 2 Dmax < 32768 (341 ms at 48 kHz; the CHR blocks stop at 20 ms). Delay memory is laid out when the
 * program is assembled (.mem, IS p.50), so a controlled depth sizes the line for the largest depth, Dmax + 2
 * words. +4 instructions, no extra registers. Bindings stay inside the param range, so d is never negative.
 */
export function chorusDepth(
  ctx: CodegenContext,
  depth: Operand,
  maxMs: number,
  fallbackMs: number,
): { size: number; label: string; emitR15(emit: Emit): void } {
  const dMax = msToSamples(maxMs, ctx.sampleRate);
  if (2 * dMax >= 32768) throw new RangeError(`chorusDepth: ${maxMs} ms is too long for a controlled depth`);
  const ms = ctx.paramValue('depth');
  if (ms !== undefined || isImm(depth)) {
    const d = Math.max(1, Math.min(dMax, msToSamples(Number(ms ?? fallbackMs), ctx.sampleRate)));
    return {
      size: d + 2,
      label: `${d} samples`,
      emitR15: (emit) => emit('wrdld', { phys: 'R15' }, { imm: d }),
    };
  }
  return {
    size: dMax + 2,
    label: `up to ${dMax} samples, set by a control`,
    emitR15: (emit) => {
      emit('multri', depth, { imm: (2 * dMax + 0.5) / 32768 });
      emit('addsi', ACC, { imm: 1.5 / 32768 });
      emit('sr', ACC, { imm: 17 });
      emit('sl', ACC, { imm: 16 });
      emit('cpy_cc', { phys: 'R15' }, ACC);
    },
  };
}

/**
 * Params whose bound value is an LFO rate (Speed), keyed `${blockType}.${paramId}`. Lowering shapes them with
 * emitRateShape instead of emitShape, so the slow end of a binding is as accurate as the fast end.
 */
const RATE = new Set<string>();

/** Mark `${type}.${param}` as an LFO rate (see RATE). Called by block modules at load time. */
export function boundAsRate(type: string, param: string): void {
  RATE.add(`${type}.${param}`);
}

export function isRateParam(type: string, p: ParamDef): boolean {
  return RATE.has(`${type}.${p.id}`);
}

/**
 * Choices that change nothing abruptly (a speed range: the LFO only turns faster), keyed like RATE. Lowering
 * fades a block out and back in around a change of any other choice on a switch (ADR-030); these change at once.
 */
const SMOOTH_CHOICE = new Set<string>();

/** Mark `${type}.${param}` as a choice that needs no fade (see SMOOTH_CHOICE). Called by block modules at load time. */
export function boundAsSmoothChoice(type: string, param: string): void {
  SMOOTH_CHOICE.add(`${type}.${param}`);
}

export function isSmoothChoice(type: string, p: ParamDef): boolean {
  return SMOOTH_CHOICE.has(`${type}.${p.id}`);
}

/**
 * Params whose bound value is a delay-line length in ms (a Time that moves the read point), keyed like RATE.
 * Lowering shapes them with emitRateShape too, with the scale rounded to the nearest S.15 step, so the shortest
 * time of a binding lands to one S.31 LSB and the rest to 2^-16 of the span (see "Delay time on a control:
 * accuracy" in BINDABILITY.md). emitShape added the shortest time with ADDSI alone, truncated (ADR-012): 1 ms of a
 * 600 ms delay is 54.6 S.15 steps, written as 54, so a pot near its bottom read 0.5 sample short at 48 kHz.
 */
const LENGTH = new Set<string>();

/** Mark `${type}.${param}` as a delay-line length (see LENGTH). Called by block modules at load time. */
export function boundAsLength(type: string, param: string): void {
  LENGTH.add(`${type}.${param}`);
}

export function isLengthParam(type: string, p: ParamDef): boolean {
  return LENGTH.has(`${type}.${p.id}`);
}

/** The value of the S.15 immediate the official assembler makes of `v`: truncate(v * (2^31 - 1)) >> 16 (ADR-012). */
export function s15Encoded(v: number): number {
  return Math.floor(Math.trunc(s15(v) * (2 ** 31 - 1)) / 65536) / 32768;
}

/**
 * The binding shape of an LFO rate (the same curves as emitShape: dst = a + (b - a) * g(src), g = s, s^2 or
 * 1 - (1 - s)^2, a and b swapped by invert), written so the error is a fraction of the VALUE, not of full scale.
 * emitShape adds its offset with ADDSI, whose step is 2^-15 of full scale (IS p.15): 0.05 Hz of a 20 Hz top is
 * 81.92 steps, truncated to 81 by the assembler (ADR-012), so the slow end of a pot ran 1.1% slow; an inverted or
 * antilog curve, which reaches its slow end through a truncated scale, up to 0.8%. Here, with m the end nearer
 * zero (the slow end) and dst = m + span * h, h the curve measured from m:
 *   h or -h, exactly: s as is; s^2 by MULTRR src, src (IS p.20); 1 - s as s - 1 by ADDSI src, -1.0 (IS p.15;
 *     -1.0 is exact in S.15, IS p.11); 1 - s^2 as s^2 - 1; (1 - s)^2 by ADDSI src, -1.0 then MULTRR ACC32, ACC32.
 *   MULTRI ACC32, +-span * 2^j  (IS p.21)  j as large as S.15 allows, so the scale keeps 15 bits
 *   SRA ACC32, j                (IS p.17)  only if j > 0
 *   ADDI ACC32, r               (IS p.14)  r = m - k * 2^-15 in S.31 LSBs, |r| <= 2^15 (a signed 16-bit integer,
 *                                          modulo, but ACC32 is far from full scale here); skipped if under 0.01%
 *   ADDSI ACC32, k * 2^-15      (IS p.15)  k = m rounded to S.15 (saturating, so the sum never wraps)
 *   CPY_CC dst, ACC32           (IS p.23)
 * so m lands to 1 LSB of S.31 with no register. Against emitShape: +1 instruction (the ADDI) for a plain or log
 * curve from the slow end, +1 more when inverted or antilog (the 1 - s step) and when the span is under 0.49 of
 * full scale (the SRA). `scaleRounding` 'nearest' rounds the scale immediate to the nearest S.15 step instead of
 * truncating it (used for delay lengths; LFO rates keep 'truncate', so their programs are unchanged).
 * Returns false, emitting nothing, for the identity. Falls back to emitShape for a negative
 * value or a span of 1 or more (no rate binding has one).
 */
/** The S.15 immediate the assembler turns into round(v * 32768) steps (it truncates, ADR-012), as tap.ts s15Nearest. */
function nearestStep(v: number): number {
  const k = Math.max(-32768, Math.min(32766, Math.round(v * 32768)));
  return (k + 0.5) / 32768;
}

export function emitRateShape(
  emit: Emit,
  src: Operand,
  dst: Operand,
  shape: Shape,
  scaleRounding: 'truncate' | 'nearest' = 'truncate',
): boolean {
  let a = shape.lo;
  let b = shape.hi;
  if (shape.invert) [a, b] = [b, a];
  if (shape.taper === 'linear' && a === 0 && b === 1) return false;
  const fromA = Math.abs(a) <= Math.abs(b);
  const m = fromA ? a : b;
  const span = fromA ? b - a : a - b;
  if (a < 0 || b < 0 || span === 0 || Math.abs(span) >= 1) return emitShape(emit, src, dst, shape);
  // `base` holds h, or -h when `neg`.
  let base: Operand = ACC;
  let neg = false;
  if (shape.taper === 'linear') {
    if (fromA) base = src;
    else {
      emit('addsi', src, { imm: -1 });
      neg = true;
    }
  } else if (shape.taper === 'log') {
    emit('multrr', src, src);
    if (!fromA) {
      emit('addsi', ACC, { imm: -1 });
      neg = true;
    }
  } else {
    emit('addsi', src, { imm: -1 });
    emit('multrr', ACC, ACC);
    if (fromA) {
      emit('addsi', ACC, { imm: -1 });
      neg = true;
    }
  }
  const f = neg ? -span : span;
  let j = 0;
  while (j < 30 && Math.abs(f) * 2 ** (j + 1) < 0.98) j++;
  // 'nearest' (delay lengths) writes the scale half a step up so the assembler's truncation lands on the nearest
  // step; 'truncate' keeps the bytes LFO-rate bindings have had since ADR-022.
  emit('multri', base, { imm: scaleRounding === 'nearest' ? nearestStep(f * 2 ** j) : s15(f * 2 ** j) });
  if (j > 0) emit('sra', ACC, { imm: j });
  if (m !== 0) {
    const k = Math.round(m * 32768);
    const r = Math.max(-32768, Math.min(32767, Math.trunc(m * (2 ** 31 - 1)) - k * 65536));
    if (Math.abs(r) / 2 ** 31 > 1e-4 * m) emit('addi', ACC, { imm: r });
    // The assembler truncates (v * (2^31 - 1)) >> 16 (ADR-012), so k/32768 itself would come out as k - 1:
    // half a step up lands on k.
    if (k !== 0) emit('addsi', ACC, { imm: (k + 0.5) / 32768 });
  }
  emit('cpy_cc', dst, ACC);
  return true;
}
