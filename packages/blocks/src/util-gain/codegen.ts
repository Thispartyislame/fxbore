// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitScale, isImm, emitter } from '../shared/fx.ts';

/**
 * out = in * amount. `amount` arrives as a linear ratio (dB already converted by lowering).
 * - constant 0 dB: CPY_CC out, in (IS p.23), no multiply.
 * - constant cut (ratio < 1): MULTRI in, ratio (IS p.21: S.15 coefficient, -1.0..+0.99997).
 * - constant boost (ratio > 1): MULTRI in, ratio / 2^n then SLS ACC32, n (IS p.16, saturating), so a boost
 *   clips at full scale instead of wrapping. MULTRI never sees an immediate >= 1.0.
 * - bound: MULTRR in, amount (IS p.20); lowering caps a bound amount just below 0 dB.
 */
export function codegen(ctx: CodegenContext): void {
  const amount = ctx.param('amount');
  const input = ctx.input('in');
  const out = ctx.output('out');
  ctx.comment('Gain: out = in * amount');
  if (isImm(amount)) {
    if (amount.imm === 1) {
      ctx.emit('cpy_cc', out, input);
      return;
    }
    emitScale(emitter(ctx), input, amount.imm);
  } else {
    ctx.emit('multrr', input, amount);
  }
  ctx.emit('cpy_cc', out, ACC);
}
