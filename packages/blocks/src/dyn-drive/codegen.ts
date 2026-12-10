// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm } from '../shared/fx.ts';
import { boundAsDbLevel, emitDbGain } from '../shared/bound.ts';

export const DRIVE_MAX_DB = 36;
/**
 * Small-signal slope of the soft clip y = 1.5x - 0.5x^3. The drive gain is divided by it (ADR-030), so a quiet
 * note comes out at exactly Drive + Level dB; before, it came out 3.5 dB louder than the labels said. The ceiling
 * (y = 1 at x = 1) is unchanged, so a hard-driven note is as loud as before.
 */
export const SOFT_CLIP_SLOPE = 1.5;
// Drive is a boost: when controlled it reaches codegen as dB / 36 (bound.ts).
boundAsDbLevel('dyn.drive', 'drive');

/**
 * Soft-clip overdrive.
 * 1. Drive: x = in * ratio(drive) / 1.5 (SOFT_CLIP_SLOPE), via MULTRI/SLS (emitScale; IS p.21, p.16). SLS saturates, so x is held in
 *    -1..+1.
 * 2. Cubic soft clip y = 1.5x - 0.5x^3, computed as y/2 = x * (0.75 - 0.25x^2) so every immediate fits S.15:
 *      CPY_CC x, ACC32      (IS p.23)
 *      MULTRR x, x          (IS p.20)  x^2
 *      MULTRI ACC32, -0.25  (IS p.21)
 *      ADDSI ACC32, 0.75    (IS p.15)
 *      MULTRR ACC32, x      (IS p.20)  y / 2
 *      SLS ACC32, 1         (IS p.16)  y, saturating
 *    Controlled drive (dB level m = dB / 36): emitDbGain, i.e. MULTRI m; ADDSI; EXP2; MULTRR in; SLS 6 (IS p.21,
 *    p.15, p.20, p.16): the same saturating gain, made with EXP2 (-0.006 dB; LOG2/EXP2 rounding UNVERIFIED).
 * 3. Level: MULTRI ACC32, ratio or MULTRR ACC32, levelReg (IS p.21 / p.20); then CPY_CC out, ACC32.
 */
/** A gain ratio in dB. */
export function dbOf(ratio: number): number {
  return 20 * Math.log10(ratio);
}

export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const level = ctx.param('level');
  const driveOp = ctx.param('drive');
  const driveDb = isImm(driveOp) ? Number(ctx.paramValue('drive') ?? 0) : undefined;
  const x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);

  if (driveDb === undefined) {
    ctx.comment('Drive from control into a soft clipper');
    emitDbGain(emit, input, driveOp, DRIVE_MAX_DB, DRIVE_MAX_DB, -dbOf(SOFT_CLIP_SLOPE));
  } else {
    ctx.comment(`Drive: +${driveDb} dB into a soft clipper`);
    emitScale(emit, input, dbToRatio(driveDb) / SOFT_CLIP_SLOPE);
  }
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
