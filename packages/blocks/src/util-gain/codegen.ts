// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitScale, isImm, emitter } from '../shared/fx.ts';
import { boundAsDbLevel, emitDbGain } from '../shared/bound.ts';

/** Amount range in dB. A constant and a control both cover all of it. */
export const GAIN_MIN_DB = -60;
export const GAIN_MAX_DB = 12;
/** A controlled Amount reaches codegen as dB / 60 (-1 .. +0.2), see bound.ts. */
const GAIN_DB_SCALE = Math.max(Math.abs(GAIN_MIN_DB), Math.abs(GAIN_MAX_DB));
// Amount can boost, so when controlled it is a dB level (as Drive, Makeup and Shelf Boost/Cut), not a ratio.
boundAsDbLevel('util.gain', 'amount');

/**
 * out = in * gain.
 * - constant 0 dB: CPY_CC out, in (IS p.23), no multiply.
 * - constant cut (ratio < 1): MULTRI in, ratio (IS p.21: S.15 coefficient, -1.0..+0.99997).
 * - constant boost (ratio > 1): MULTRI in, ratio / 2^n then SLS ACC32, n (IS p.16, saturating), so a boost
 *   clips at full scale instead of wrapping. MULTRI never sees an immediate >= 1.0.
 * - controlled (dB level m = dB / 60, -1 .. +0.2): emitDbGain, i.e.
 *     MULTRI m, 60/6.02/32 ; ADDSI ACC32, -2/32 - guard ; EXP2 ACC32    2^(dB/6.02) / 4    (IS p.21, p.15)
 *     MULTRR ACC32, in ; SLS ACC32, 2                                      x in, saturating  (IS p.20, p.16)
 *   so -60..+12 dB in even dB steps across the control's travel, and a boost clips at full scale as the
 *   constant boost does. -0.006 dB from EXP2_GUARD; the chip's LOG2/EXP2 rounding is UNVERIFIED (STATUS Q3).
 */
export function codegen(ctx: CodegenContext): void {
  const amount = ctx.param('amount');
  const input = ctx.input('in');
  const out = ctx.output('out');
  const emit = emitter(ctx);
  ctx.comment('Gain: out = in * amount');
  if (isImm(amount)) {
    if (amount.imm === 1) {
      ctx.emit('cpy_cc', out, input);
      return;
    }
    emitScale(emit, input, amount.imm);
  } else {
    emitDbGain(emit, input, amount, GAIN_DB_SCALE, GAIN_MAX_DB);
  }
  ctx.emit('cpy_cc', out, ACC);
}
