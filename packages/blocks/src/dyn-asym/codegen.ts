// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import { boundAsDbLevel, emitDbGain } from '../shared/bound.ts';

export const ASYM_DRIVE_MAX = 30;
export const ASYM_BIAS_MAX = 50;
/** Built-in DC blocker cutoff, Hz. */
export const ASYM_DC_HZ = 10;
// Drive is a boost: when controlled it reaches codegen as dB / 30 (bound.ts).
boundAsDbLevel('dyn.asym', 'drive');

/** The cubic soft clip used here and in dyn.drive: s(u) = 1.5u - 0.5u^3 for u in -1..1. */
export function softClip(u: number): number {
  return 1.5 * u - 0.5 * u * u * u;
}

/**
 * Small-signal slope of the soft clip at the bias point: s'(b) = 1.5 (1 - b^2). The drive gain is divided by it
 * (ADR-030), so a quiet note comes out at exactly Drive + Level dB (before: about 3 dB louder at Bias 25%).
 */
export function softClipSlope(b: number): number {
  return 1.5 * (1 - b * b);
}

/**
 * Asymmetric waveshaper: the sound is shifted up by a bias before a soft clipper, so the top of the wave hits
 * the ceiling sooner than the bottom. That makes even overtones (an octave above), the "warm" side of
 * distortion. All at half scale, doubled at the end:
 * 1. Drive: emitScale(in, G / s'(b)) (MULTRI/SLS, IS p.21, p.16; saturating, so x is held in -1..+1). Dividing
 *    by the clip's slope at the bias point (softClipSlope) makes the small-signal gain exactly Drive x Level.
 * 2. Bias: ADDSI ACC32, b (IS p.15, saturating), u = x + b held in -1..+1.
 * 3. h = s(u) / 2 = u * (0.75 - 0.25u^2): CPY_CC u; MULTRR u, u; MULTRI ACC32, -0.25; ADDSI ACC32, 0.75;
 *    MULTRR ACC32, u (IS p.23, p.20, p.21, p.15, p.20), as dyn.drive.
 * 4. Remove the bias's own output: ADDSI ACC32, -s(b) / 2 (IS p.15), so silence stays silence.
 * 5. DC blocker (as filter.dcblock, 10 Hz): the lopsided wave has an average that is not zero. CPY_CC v;
 *    SUBS v, avg; MULTRI ACC32, k; ADDS ACC32, avg; CPY_CC avg; SUBS v, avg (IS p.23, p.15, p.21, p.14).
 * Controlled drive (dB level m = dB / 30): step 1 is emitDbGain (MULTRI m; ADDSI; EXP2; MULTRR in; SLS 5; IS p.21,
 *   p.15, p.20, p.16), -0.006 dB, LOG2/EXP2 rounding UNVERIFIED. Controlled bias (register b = % / 100, 0..0.5):
 *   s(b)/2 is computed first, exactly as step 3 (MULTRR b, b; CPY_CC q; MULTRI q, -0.25; ADDSI 0.75; MULTRR ACC32, b;
 *   CPY_CC sb), then step 2 is ADDS ACC32, b and step 4 SUBS ACC32, sb (IS p.14, p.15). The drive is divided by
 *   1.5 up front and multiplied by r = 1 / (1 - q) ~= 1 + q + q^2 + q^3 after, q = b^2 (within 0.04 dB for b up to
 *   0.5): r / 2 by Horner, MULTRI q, 0.5; ADDSI 0.5; (MULTRR ACC32, q; ADDSI 0.5) x 2; CPY_CC r (IS p.21, p.15,
 *   p.20), then MULTRR ACC32, r; SLS ACC32, 1 after the drive gain (IS p.20, p.16). +15 instructions, +2 registers.
 * 6. Level and the factor 2: emitScale(ACC32, 2 * level) for a constant level, or MULTRR ACC32, level then
 *    SLS ACC32, 1 for a controlled one (IS p.20, p.16, saturating). CPY_CC out, ACC32.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const level = ctx.param('level');
  const driveOp = ctx.param('drive');
  const biasOp = ctx.param('bias');
  const driveDb = isImm(driveOp)
    ? Math.min(ASYM_DRIVE_MAX, Math.max(0, Number(ctx.paramValue('drive') ?? 12)))
    : undefined;
  const biasPct = isImm(biasOp)
    ? Math.min(ASYM_BIAS_MAX, Math.max(0, Number(ctx.paramValue('bias') ?? 25)))
    : undefined;
  const b = biasPct === undefined ? 0 : biasPct / 100;
  const u = ctx.alloc('u', { cls: 'coreReg', lifetime: 'sample' });
  const v = ctx.alloc('v', { cls: 'coreReg', lifetime: 'sample' });
  const avg = ctx.alloc('avg', { cls: 'coreReg', lifetime: 'persistent' });
  const k = s15(1 - Math.exp((-2 * Math.PI * ASYM_DC_HZ) / fs));
  const emit = emitter(ctx);

  const driveText = driveDb === undefined ? 'drive from control' : `+${driveDb} dB`;
  ctx.comment(
    `Asymmetric drive: ${driveText}, bias ${biasPct === undefined ? 'from control' : `${biasPct}%`}`,
  );
  let sb: ReturnType<CodegenContext['alloc']> | undefined;
  let r: ReturnType<CodegenContext['alloc']> | undefined;
  if (biasPct === undefined) {
    ctx.comment(
      'Bias from control: its own output s(b)/2, removed again below; r = 1 / (1 - b^2), at half scale',
    );
    sb = ctx.alloc('sb', { cls: 'coreReg', lifetime: 'sample' });
    r = ctx.alloc('r', { cls: 'coreReg', lifetime: 'sample' });
    emit('multrr', biasOp, biasOp);
    emit('cpy_cc', u, ACC);
    emit('multri', u, { imm: 0.5 });
    emit('addsi', ACC, { imm: 0.5 });
    emit('multrr', ACC, u);
    emit('addsi', ACC, { imm: 0.5 });
    emit('multrr', ACC, u);
    emit('addsi', ACC, { imm: 0.5 });
    emit('cpy_cc', r, ACC);
    emit('multri', u, { imm: -0.25 });
    emit('addsi', ACC, { imm: 0.75 });
    emit('multrr', ACC, biasOp);
    emit('cpy_cc', sb, ACC);
  }
  // The clip's slope at the bias point: exact for a fixed bias; 1.5 here and r below for a bias on a control.
  const slope = softClipSlope(b);
  const trim = -20 * Math.log10(slope);
  if (driveDb === undefined) emitDbGain(emit, input, driveOp, ASYM_DRIVE_MAX, ASYM_DRIVE_MAX, trim);
  else emitScale(emit, input, dbToRatio(driveDb) / slope);
  if (r) {
    emit('multrr', ACC, r);
    emit('sls', ACC, { imm: 1 });
  }
  if (sb) emit('adds', ACC, biasOp);
  else if (b > 0) emit('addsi', ACC, { imm: s15(b) });
  emit('cpy_cc', u, ACC);
  emit('multrr', u, u);
  emit('multri', ACC, { imm: -0.25 });
  emit('addsi', ACC, { imm: 0.75 });
  emit('multrr', ACC, u);
  if (sb) emit('subs', ACC, sb);
  else if (b > 0) emit('addsi', ACC, { imm: s15(-softClip(b) / 2) });
  ctx.comment('Remove the average (DC) that the lopsided wave adds');
  emit('cpy_cc', v, ACC);
  emit('subs', v, avg);
  emit('multri', ACC, { imm: k });
  emit('adds', ACC, avg);
  emit('cpy_cc', avg, ACC);
  emit('subs', v, avg);
  if (isImm(level)) {
    emitScale(emit, ACC, 2 * level.imm);
  } else {
    emit('multrr', ACC, level);
    emit('sls', ACC, { imm: 1 });
  }
  emit('cpy_cc', out, ACC);
}
