// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { emitScaledPoly, planScaledPoly, type ScaledPoly } from '../shared/bound.ts';

export const DC_FREQ_MIN = 5;
export const DC_FREQ_MAX = 80;

/** The averaging step for a cutoff of `fc` Hz: k = 1 - e^(-2*pi*fc/fs) (IS p.45 form). */
export function dcK(fc: number, fs: number): number {
  return 1 - Math.exp((-2 * Math.PI * fc) / fs);
}

/** The Cutoff's runtime mapping at `fs`: k(n) for n = fc / 80 (BINDABILITY.md, approach (b)). */
export function dcPoly(fs: number): ScaledPoly {
  return planScaledPoly((n) => dcK(n * DC_FREQ_MAX, fs), DC_FREQ_MIN / DC_FREQ_MAX, 1, 2);
}

/**
 * DC blocker: a one-pole high-pass with a very low cutoff. A slow average of the input (the "DC") is tracked
 * and subtracted:
 *   SUBS in, avg        ACC32 = x - avg, saturated            (IS p.15)
 *   MULTRI ACC32, k     k = 1 - e^(-2*pi*fc/fs) as S.15       (IS p.21; coefficient form IS p.45)
 *   ADDS ACC32, avg     avg + k(x - avg), saturated           (IS p.14)
 *   CPY_CC avg, ACC32                                         (IS p.23)
 *   SUBS in, avg        out = x - avg                         (IS p.15)
 *   CPY_CC out, ACC32                                         (IS p.23)
 * A constant cutoff: S.15 holds k to 1/32768, i.e. about 0.25 Hz at 48 kHz.
 * A cutoff on a control (register n = fc / 80): k = n * P(n), a quadratic fitted at build time
 * (emitScaledPoly: MULTRI, ADDSI, MULTRR, ADDSI, MULTRR, SRA; IS p.21, p.15, p.20, p.17), within 0.02% of the
 * exact k in frequency; CPY_CC k and MULTRR ACC32, k instead of the MULTRI (IS p.23, p.20). k is then a full
 * S.31 value, finer than the constant's S.15. +7 instructions, +1 register.
 */
export function codegen(ctx: CodegenContext): void {
  const freq = ctx.param('freq');
  const fc = isImm(freq) ? Math.min(DC_FREQ_MAX, Math.max(DC_FREQ_MIN, freq.imm)) : undefined;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const avg = ctx.alloc('avg', { cls: 'coreReg', lifetime: 'persistent' });
  const emit = emitter(ctx);
  let k: Operand;
  if (fc === undefined) {
    ctx.comment('DC blocker: cutoff from control, averaging step from a fitted curve');
    emitScaledPoly(emit, freq, dcPoly(ctx.sampleRate));
    k = ctx.alloc('k', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', k, ACC);
  } else {
    k = { imm: s15(dcK(fc, ctx.sampleRate)) };
    ctx.comment(`DC blocker: subtract a ${fc} Hz running average`);
  }
  emit('subs', input, avg);
  emit(isImm(k) ? 'multri' : 'multrr', ACC, k);
  emit('adds', ACC, avg);
  emit('cpy_cc', avg, ACC);
  emit('subs', input, avg);
  emit('cpy_cc', out, ACC);
}
