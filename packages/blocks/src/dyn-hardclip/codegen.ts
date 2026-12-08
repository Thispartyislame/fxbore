// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm } from '../shared/fx.ts';
import { boundAsDbLevel, emitDbGain } from '../shared/bound.ts';

export const HARDCLIP_DRIVE_MAX = 40;
// Drive is a boost: when controlled it reaches codegen as dB / 40 (bound.ts).
boundAsDbLevel('dyn.hardclip', 'drive');

/**
 * Hard clipper: y = level * clamp(G * x, -1, +1).
 * 1. Drive: emitScale(in, G): MULTRI in, G / 2^n then SLS ACC32, n (IS p.21, p.16). SLS saturates to the largest
 *    positive or negative value, so anything past full scale is cut off flat: that is the hard clip.
 *    At 0 dB the input is copied (CPY_CC, IS p.23) and only full-scale peaks are clipped.
 *    Controlled drive (dB level m = dB / 40): emitDbGain: MULTRI m; ADDSI; EXP2; MULTRR in; SLS 7 (IS p.21, p.15,
 *    p.20, p.16), the same saturating clip (gain -0.006 dB; LOG2/EXP2 rounding UNVERIFIED).
 * 2. Level: MULTRI ACC32, ratio or MULTRR ACC32, levelReg (IS p.21 / p.20); skipped at 0 dB.
 * 3. CPY_CC out, ACC32.
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const level = ctx.param('level');
  const driveOp = ctx.param('drive');
  const driveDb = isImm(driveOp)
    ? Math.min(HARDCLIP_DRIVE_MAX, Math.max(0, Number(ctx.paramValue('drive') ?? 18)))
    : undefined;
  const emit = emitter(ctx);

  if (driveDb === undefined) {
    ctx.comment('Hard clip: drive from control into the ceiling');
    emitDbGain(emit, input, driveOp, HARDCLIP_DRIVE_MAX, HARDCLIP_DRIVE_MAX);
  } else {
    ctx.comment(`Hard clip: +${driveDb} dB into the ceiling`);
    emitScale(emit, input, dbToRatio(driveDb));
  }
  if (!isImm(level)) emit('multrr', ACC, level);
  else if (level.imm < 1) emit('multri', ACC, level);
  emit('cpy_cc', out, ACC);
}
