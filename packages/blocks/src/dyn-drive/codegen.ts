// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm } from '../shared/fx.ts';

/**
 * Soft-clip overdrive.
 * 1. Drive: x = in * ratio(drive), via MULTRI/SLS (emitScale; IS p.21, p.16). SLS saturates, so x is held in
 *    -1..+1.
 * 2. Cubic soft clip y = 1.5x - 0.5x^3, computed as y/2 = x * (0.75 - 0.25x^2) so every immediate fits S.15:
 *      CPY_CC x, ACC32      (IS p.23)
 *      MULTRR x, x          (IS p.20)  x^2
 *      MULTRI ACC32, -0.25  (IS p.21)
 *      ADDSI ACC32, 0.75    (IS p.15)
 *      MULTRR ACC32, x      (IS p.20)  y / 2
 *      SLS ACC32, 1         (IS p.16)  y, saturating
 * 3. Level: MULTRI ACC32, ratio or MULTRR ACC32, levelReg (IS p.21 / p.20); then CPY_CC out, ACC32.
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const level = ctx.param('level');
  const driveDb = Number(ctx.paramValue('drive') ?? 0);
  const x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);

  ctx.comment(`Drive: +${driveDb} dB into a soft clipper`);
  emitScale(emit, input, dbToRatio(driveDb));
  emit('cpy_cc', x, ACC);
  emit('multrr', x, x);
  emit('multri', ACC, { imm: -0.25 });
  emit('addsi', ACC, { imm: 0.75 });
  emit('multrr', ACC, x);
  emit('sls', ACC, { imm: 1 });
  if (!isImm(level)) emit('multrr', ACC, level);
  else if (level.imm < 1) emit('multri', ACC, level);
  emit('cpy_cc', out, ACC);
}
