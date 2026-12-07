// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import { envCoefficient } from '../dyn-envelope/codegen.ts';
import { EXP2_GUARD } from '../filter-tilt/codegen.ts';

export const COMP_THRESHOLD_MIN = -50;
export const COMP_THRESHOLD_MAX = 0;
export const COMP_RATIO_MIN = 1;
export const COMP_RATIO_MAX = 20;
export const COMP_ATTACK_MIN = 0.5;
export const COMP_ATTACK_MAX = 100;
export const COMP_RELEASE_MIN = 10;
export const COMP_RELEASE_MAX = 2000;
export const COMP_MAKEUP_MAX = 24;
/**
 * Added to the level before LOG2: 2^-15 (about -90 dB). LOG2 of 0 is not defined by IS p.21 (UNVERIFIED on the
 * chip), so the detector never hands it a 0. Below the lowest threshold (-50 dB) this changes nothing.
 */
export const LOG_FLOOR = 1 / 32768;

/**
 * Compressor (feed-forward, in log2 units). With level L = log2(env), threshold T = log2(thr) and ratio R:
 *   gain = 2^(-(1 - 1/R) * max(L - T, 0)),  y = x * gain * makeup
 * so above the threshold every 6 dB more input gives 6/R dB more output.
 * 1. Detector, as dyn.envelope: env moves towards |x| with the attack step when |x| is above it, the release
 *    step when below: ABS; SUBS; CPY_CC d; SRA 31; AND kDiff; SUBS kAtt, ACC32; MULTRR ACC32, d; ADDS env;
 *    CPY_CC env (IS p.14, p.15, p.23, p.17, p.30, p.20). kAtt, kDiff are S.31 header presets.
 * 2. ADDSI ACC32, 2^-15 (IS p.15), LOG2 ACC32 (IS p.21): ACC32 = L in S5.26, i.e. the fraction L / 32.
 * 3. Constant threshold: ADDSI ACC32, -T / 32 (IS p.15). Controlled threshold (a ratio register): LOG2 thr;
 *    CPY_CC lt (before step 1) and SUBS ACC32, lt here.
 * 4. max(., 0): CPY_CC o; SRA ACC32, 31; INV ACC32; AND ACC32, o (IS p.23, p.17, p.30).
 * 5. MULTRI ACC32, -(1 - 1/R) (IS p.21); ADDSI ACC32, -2^-15 (EXP2 needs a negative input, IS p.21: the gain is
 *    0.99932 times too small, -0.006 dB); EXP2 ACC32 (IS p.21): ACC32 = gain in S.31.
 * 6. MULTRR ACC32, in (IS p.20); makeup with emitScale (MULTRI/SLS, IS p.21, p.16, saturating); CPY_CC out.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const ratio = clamp(Number(ctx.paramValue('ratio') ?? 4), COMP_RATIO_MIN, COMP_RATIO_MAX);
  const attackMs = clamp(Number(ctx.paramValue('attack') ?? 5), COMP_ATTACK_MIN, COMP_ATTACK_MAX);
  const releaseMs = clamp(Number(ctx.paramValue('release') ?? 150), COMP_RELEASE_MIN, COMP_RELEASE_MAX);
  const makeupDb = clamp(Number(ctx.paramValue('makeup') ?? 6), 0, COMP_MAKEUP_MAX);
  const kAtt = envCoefficient(attackMs, fs);
  const kRel = envCoefficient(releaseMs, fs);
  const input = ctx.input('in');
  const out = ctx.output('out');
  const thr = ctx.param('threshold');
  const env = ctx.alloc('env', { cls: 'coreReg', lifetime: 'persistent' });
  const d = ctx.alloc('d', { cls: 'coreReg', lifetime: 'sample' });
  const kAttReg = ctx.alloc('katt', { cls: 'coreReg', lifetime: 'persistent' });
  const kDiffReg = ctx.alloc('kdiff', { cls: 'coreReg', lifetime: 'persistent' });
  const o = ctx.alloc('o', { cls: 'coreReg', lifetime: 'sample' });
  ctx.preset(env, 0, 'S.31');
  ctx.preset(kAttReg, kAtt, 'S.31');
  ctx.preset(kDiffReg, kAtt - kRel, 'S.31');
  const emit = emitter(ctx);

  ctx.comment(`Compressor: ratio ${ratio}:1, attack ${attackMs} ms, release ${releaseMs} ms`);
  let lt: ReturnType<CodegenContext['alloc']> | undefined;
  if (!isImm(thr)) {
    lt = ctx.alloc('lt', { cls: 'coreReg', lifetime: 'sample' });
    emit('log2', thr);
    emit('cpy_cc', lt, ACC);
  }
  emit('abs', input);
  emit('subs', ACC, env);
  emit('cpy_cc', d, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('and', ACC, kDiffReg);
  emit('subs', kAttReg, ACC);
  emit('multrr', ACC, d);
  emit('adds', ACC, env);
  emit('cpy_cc', env, ACC);
  emit('addsi', ACC, { imm: LOG_FLOOR });
  emit('log2', ACC);
  if (isImm(thr)) emit('addsi', ACC, { imm: s15(-Math.log2(thr.imm) / 32) });
  else emit('subs', ACC, lt!);
  emit('cpy_cc', o, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('inv', ACC);
  emit('and', ACC, o);
  emit('multri', ACC, { imm: s15(-(1 - 1 / ratio)) });
  emit('addsi', ACC, { imm: -EXP2_GUARD });
  emit('exp2', ACC);
  emit('multrr', ACC, input);
  emitScale(emit, ACC, dbToRatio(makeupDb));
  emit('cpy_cc', out, ACC);
}
