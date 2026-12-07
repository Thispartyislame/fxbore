// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';

export const ASYM_DRIVE_MAX = 30;
export const ASYM_BIAS_MAX = 50;
/** Built-in DC blocker cutoff, Hz. */
export const ASYM_DC_HZ = 10;

/** The cubic soft clip used here and in dyn.drive: s(u) = 1.5u - 0.5u^3 for u in -1..1. */
export function softClip(u: number): number {
  return 1.5 * u - 0.5 * u * u * u;
}

/**
 * Asymmetric waveshaper: the sound is shifted up by a bias before a soft clipper, so the top of the wave hits
 * the ceiling sooner than the bottom. That makes even overtones (an octave above), the "warm" side of
 * distortion. All at half scale, doubled at the end:
 * 1. Drive: emitScale(in, G) (MULTRI/SLS, IS p.21, p.16; saturating, so x is held in -1..+1).
 * 2. Bias: ADDSI ACC32, b (IS p.15, saturating), u = x + b held in -1..+1.
 * 3. h = s(u) / 2 = u * (0.75 - 0.25u^2): CPY_CC u; MULTRR u, u; MULTRI ACC32, -0.25; ADDSI ACC32, 0.75;
 *    MULTRR ACC32, u (IS p.23, p.20, p.21, p.15, p.20), as dyn.drive.
 * 4. Remove the bias's own output: ADDSI ACC32, -s(b) / 2 (IS p.15), so silence stays silence.
 * 5. DC blocker (as filter.dcblock, 10 Hz): the lopsided wave has an average that is not zero. CPY_CC v;
 *    SUBS v, avg; MULTRI ACC32, k; ADDS ACC32, avg; CPY_CC avg; SUBS v, avg (IS p.23, p.15, p.21, p.14).
 * 6. Level and the factor 2: emitScale(ACC32, 2 * level) for a constant level, or MULTRR ACC32, level then
 *    SLS ACC32, 1 for a controlled one (IS p.20, p.16, saturating). CPY_CC out, ACC32.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const level = ctx.param('level');
  const driveDb = Math.min(ASYM_DRIVE_MAX, Math.max(0, Number(ctx.paramValue('drive') ?? 12)));
  const biasPct = Math.min(ASYM_BIAS_MAX, Math.max(0, Number(ctx.paramValue('bias') ?? 25)));
  const b = biasPct / 100;
  const u = ctx.alloc('u', { cls: 'coreReg', lifetime: 'sample' });
  const v = ctx.alloc('v', { cls: 'coreReg', lifetime: 'sample' });
  const avg = ctx.alloc('avg', { cls: 'coreReg', lifetime: 'persistent' });
  const k = s15(1 - Math.exp((-2 * Math.PI * ASYM_DC_HZ) / fs));
  const emit = emitter(ctx);

  ctx.comment(`Asymmetric drive: +${driveDb} dB, bias ${biasPct}%`);
  emitScale(emit, input, dbToRatio(driveDb));
  if (b > 0) emit('addsi', ACC, { imm: s15(b) });
  emit('cpy_cc', u, ACC);
  emit('multrr', u, u);
  emit('multri', ACC, { imm: -0.25 });
  emit('addsi', ACC, { imm: 0.75 });
  emit('multrr', ACC, u);
  if (b > 0) emit('addsi', ACC, { imm: s15(-softClip(b) / 2) });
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
