// Helpers for params that follow a pot, a switch or another control at runtime ("everything is tweakable",
// brief §4.2). Every instruction is cited to "FX Core Instruction Set" v1.2 (IS) by page. Research and the
// per-param table: packages/blocks/BINDABILITY.md.
import type { BlockDef, CodegenContext, Operand, ParamDef } from '@fxstudio/contracts';
import { ACC, dbToRatio, paramScale, s15, type Emit } from './fx.ts';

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
 */
export function emitDbGain(emit: Emit, src: Operand, m: Operand, dbScale: number, maxDb: number): void {
  const shift = headroomShift(maxDb);
  emitDbExponent(emit, m, dbScale);
  emit('addsi', ACC, { imm: s15(-shift / 32 - EXP2_GUARD) });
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

/** The constant choice index of an enum/bool param (option order), or undefined when bound. */
export function choiceIndex(ctx: CodegenContext, def: BlockDef, id: string): number | undefined {
  const v = ctx.paramValue(id);
  if (v === undefined) return undefined;
  const p = def.params.find((x) => x.id === id)!;
  if (p.kind === 'bool') return v === true ? 1 : 0;
  const i = p.options?.findIndex((o) => o.value === v) ?? -1;
  return Math.max(0, i);
}
