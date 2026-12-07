// Every instruction below is cited to "FX Core Instruction Set" v1.2 (IS), September 2025, by page.
// Operand conventions that the allocator (A1) must honour are listed in OPERAND CONVENTIONS below.
import type { CodegenContext, Operand, ParamDef } from '@fxstudio/contracts';

/**
 * OPERAND CONVENTIONS (A2 -> A1; proposed, see report):
 * - `{ sym: '<node>::<local>' }` from `alloc(local, { cls: 'coreReg' })` is a core register R0-R14.
 * - `{ sym: S }` from `alloc(local, { cls: 'delay', size })` is the HEAD (write) address of a delay block of
 *   at least `size` words, like a `.mem` name (IS p.50).
 * - `{ sym: S }` from `alloc(local, { cls: 'sineLfo' })` is the LFO selector reserved word LFOn (IS p.41;
 *   SIN and POS are 0, so `LFOn` alone means sine, positive). `{ sym: S + '.S' }`, `S + '.C'`, `S + '.F'`
 *   name that LFO's SFRs LFOn_S, LFOn_C and LFOn_F (IS p.41).
 * - `{ phys: 'R15' }` is PARAM0 (IS p.9); CHR reads it, so the allocator must not keep anything live in it
 *   across a CHR.
 */

export const ACC: Operand = { phys: 'ACC32' };

/** Largest S.15 immediate: +0.99997 (IS p.11: S.X range is -1.0 to +0.99..). */
export const S15_MAX = 32767 / 32768;
export const S15_MIN = -1;

export type Emit = (op: string, ...args: Operand[]) => void;

export function isImm(o: Operand): o is { imm: number; format?: string } {
  return 'imm' in o;
}

/** Clamp to the S.15 immediate range used by MULTRI and ADDSI (IS p.15, p.21). */
export function s15(x: number): number {
  return Math.min(S15_MAX, Math.max(S15_MIN, x));
}

/**
 * ACC32 = src * factor, for any finite factor.
 * |factor| < 1 or factor = -1: MULTRI src, factor (IS p.21).
 * |factor| >= 1: MULTRI src, factor / 2^n then SLS ACC32, n, the saturating left shift (IS p.16), so the result
 * clips cleanly at full scale. factor = 1: CPY_CC ACC32, src (IS p.23).
 */
export function emitScale(emit: Emit, src: Operand, factor: number): void {
  if (factor === 1) {
    if (!('phys' in src && src.phys === 'ACC32')) emit('cpy_cc', ACC, src);
    return;
  }
  if (factor >= S15_MIN && factor < 1) {
    emit('multri', src, { imm: factor });
    return;
  }
  const n = Math.ceil(Math.log2(Math.abs(factor)) + 1e-12);
  const shift = Math.min(31, Math.max(1, n));
  emit('multri', src, { imm: s15(factor / 2 ** shift) });
  emit('sls', ACC, { imm: shift });
}

export type Taper = 'linear' | 'log' | 'antilog';

export interface Shape {
  /** Value at the start of the travel (src = 0), normalized, in [-1, 1]. */
  lo: number;
  /** Value at the end of the travel (src = 1), normalized, in [-1, 1]. */
  hi: number;
  taper: Taper;
  invert: boolean;
}

/**
 * dst = lo + (hi - lo) * taper(src), src in [0, 1].
 * - log:     taper(s) = s^2            via MULTRR src, src (IS p.20)
 * - antilog: taper(s) = 1 - (1 - s)^2  via ADDSI src, -1.0 (IS p.15) then MULTRR ACC32, ACC32 (IS p.20),
 *            rewritten as hi + (lo - hi) * (1 - s)^2 so no constant 1.0 is needed (S.15 can't hold +1.0).
 * - invert swaps lo and hi.
 * Then the scale (emitScale), the offset with ADDSI ACC32, A (IS p.15, saturating) and CPY_CC dst, ACC32
 * (IS p.23). Returns false, emitting nothing, when the shape is the identity (caller can use src as is).
 */
export function emitShape(emit: Emit, src: Operand, dst: Operand, shape: Shape): boolean {
  let a = shape.lo;
  let b = shape.hi;
  if (shape.invert) [a, b] = [b, a];
  let base = src;
  let offset = a;
  let scale = b - a;
  if (shape.taper === 'log') {
    emit('multrr', src, src);
    base = ACC;
  } else if (shape.taper === 'antilog') {
    emit('addsi', src, { imm: -1 });
    emit('multrr', ACC, ACC);
    base = ACC;
    offset = b;
    scale = a - b;
  }
  // Identity only if no taper instruction was emitted (src may itself be ACC32, so compare by taper, not operand).
  if (shape.taper === 'linear' && offset === 0 && scale === 1) return false;
  if (offset !== 0 && Math.abs(scale) > 1) {
    // A range that crosses zero (e.g. -1..+1, scale 2): scaling first with the saturating SLS would clip at
    // full scale before the offset is added (a pot at full read as the middle). So scale and offset are both
    // divided by 2^n and the sum is shifted back up once, saturating only the final value.
    const n = Math.min(31, Math.max(1, Math.ceil(Math.log2(Math.abs(scale)) + 1e-12)));
    emit('multri', base, { imm: s15(scale / 2 ** n) });
    emit('addsi', ACC, { imm: s15(offset / 2 ** n) });
    emit('sls', ACC, { imm: n });
  } else {
    emitScale(emit, base, scale);
    if (offset !== 0) emit('addsi', ACC, { imm: s15(offset) });
  }
  emit('cpy_cc', dst, ACC);
  return true;
}

/**
 * Bound params reach codegen as a register holding a NORMALIZED value (lowering applies the binding shape):
 * - unit dB: linear amplitude ratio 10^(dB/20) (at most +0.99997, i.e. just under 0 dB);
 * - unit %: value / 100;
 * - anything else: value / max(|min|, |max|).
 * Constant params reach codegen as `{ imm }` in engineering units (dB already turned into a ratio).
 */
export function paramScale(p: ParamDef): number {
  if (p.unit === 'dB') return 1;
  if (p.unit === '%') return 100;
  return Math.max(Math.abs(p.min ?? 0), Math.abs(p.max ?? 1)) || 1;
}

export function dbToRatio(db: number): number {
  return Math.pow(10, db / 20);
}

/** The header-preset hook of `CodegenContext` (contracts 0.6.0, ADR-013). */
export type PresetFn = CodegenContext['preset'];

/** LFO frequency coefficient as an S.31 fraction: LFOn_F = (2^31 - 1) * 2*pi*F / Fs (DS_V1 p.13). */
export function lfoCoefficient(hz: number, sampleRate: number): number {
  return (2 * Math.PI * hz) / sampleRate;
}

/** Number of samples in `ms` at `sampleRate`, rounded, at least 1. */
export function msToSamples(ms: number, sampleRate: number): number {
  return Math.max(1, Math.round((ms * sampleRate) / 1000));
}

/** Largest delay block the chip can hold: 32K x 16-bit words (IS p.9, DS_V1 p.12); `.mem` adds one (IS p.50). */
export const DELAY_WORDS_MAX = 32767;

/** `ctx.emit` as a plain function, for the shared emitters. */
export function emitter(ctx: CodegenContext): Emit {
  return (op, ...args) => ctx.emit(op, ...args);
}
