// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import {
  boundAsDbLevel,
  emitDbExponent,
  emitTimeStep,
  EXP2_GUARD,
  EXP2_GUARD_FACTOR,
  headroomShift,
} from '../shared/bound.ts';
import { envCoefficient } from '../dyn-envelope/codegen.ts';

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

// Makeup is a boost (0..24 dB): when controlled it reaches codegen as dB / 24, not as a ratio (bound.ts).
boundAsDbLevel('dyn.compressor', 'makeup');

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
 *
 * Every setting can follow a pot or another control (packages/blocks/BINDABILITY.md). A controlled setting
 * adds code before step 1:
 * - Ratio (register r = R / 20): 1/R = 2^-log2(R): LOG2 r; NEG; ADDSI -log2(20)/32 - guard; EXP2 (= 0.99932 / R);
 *   ADDSI -0.99932; CPY_CC ns (IS p.21, p.15, p.23). ns = -0.99932 (1 - 1/R) replaces the MULTRI of step 5 by
 *   MULTRR ACC32, ns (IS p.20). +6 instructions, +1 register.
 * - Attack / Release (register a = ms / max): the step 1 / (N + 0.5) for N = the time in samples, from
 *   emitTimeStep (ADDSI, LOG2, NEG, ADDSI, EXP2; within 0.02% of 1 - e^(-1/N)) and CPY_CC kAtt, or SUBS kAtt;
 *   CPY_CC kDiff for the release (IS p.15, p.23): kAtt and kDiff are then computed each sample instead of
 *   preset. A constant Release next to a controlled Attack keeps kRel in a preset MREG (+1 MREG, CPY_CM, IS p.23).
 * - Makeup (dB level m = dB / 24): folded into the gain exponent of step 5. MULTRI m, 24/6.02/32; CPY_CC mk
 *   before step 1; after the slope ADDS ACC32, mk; ADDSI -4/32 - guard; EXP2; MULTRR ACC32, in; SLS 4
 *   (IS p.21, p.23, p.14, p.15, p.20, p.16): the gain is made 16 times too small, then shifted back up with
 *   saturation. +3 instructions, +1 register.
 * Results of the controlled paths depend on the chip's LOG2/EXP2 rounding, UNVERIFIED (STATUS question 3).
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const input = ctx.input('in');
  const out = ctx.output('out');
  const thr = ctx.param('threshold');
  const ratioOp = ctx.param('ratio');
  const attackOp = ctx.param('attack');
  const releaseOp = ctx.param('release');
  const makeupOp = ctx.param('makeup');
  const ratio = isImm(ratioOp) ? clamp(ratioOp.imm, COMP_RATIO_MIN, COMP_RATIO_MAX) : undefined;
  const attackMs = isImm(attackOp) ? clamp(attackOp.imm, COMP_ATTACK_MIN, COMP_ATTACK_MAX) : undefined;
  const releaseMs = isImm(releaseOp) ? clamp(releaseOp.imm, COMP_RELEASE_MIN, COMP_RELEASE_MAX) : undefined;
  // A constant makeup arrives as a ratio (lowering folds dB); read the dB value itself.
  const makeupDb = isImm(makeupOp)
    ? clamp(Number(ctx.paramValue('makeup') ?? 6), 0, COMP_MAKEUP_MAX)
    : undefined;
  const env = ctx.alloc('env', { cls: 'coreReg', lifetime: 'persistent' });
  const d = ctx.alloc('d', { cls: 'coreReg', lifetime: 'sample' });
  const kAttReg = ctx.alloc('katt', {
    cls: 'coreReg',
    lifetime: attackMs === undefined ? 'sample' : 'persistent',
  });
  const computedDiff = attackMs === undefined || releaseMs === undefined;
  const kDiffReg = ctx.alloc('kdiff', { cls: 'coreReg', lifetime: computedDiff ? 'sample' : 'persistent' });
  const o = ctx.alloc('o', { cls: 'coreReg', lifetime: 'sample' });
  ctx.preset(env, 0, 'S.31');
  if (attackMs !== undefined) ctx.preset(kAttReg, envCoefficient(attackMs, fs), 'S.31');
  if (attackMs !== undefined && releaseMs !== undefined) {
    ctx.preset(kDiffReg, envCoefficient(attackMs, fs) - envCoefficient(releaseMs, fs), 'S.31');
  }
  const emit = emitter(ctx);
  const say = (v: number | undefined, unit: string) => (v === undefined ? 'from control' : `${v}${unit}`);

  ctx.comment(
    `Compressor: ratio ${say(ratio, ':1')}, attack ${say(attackMs, ' ms')}, release ${say(releaseMs, ' ms')}`,
  );
  let lt: Operand | undefined;
  if (!isImm(thr)) {
    lt = ctx.alloc('lt', { cls: 'coreReg', lifetime: 'sample' });
    emit('log2', thr);
    emit('cpy_cc', lt, ACC);
  }
  let ns: Operand | undefined;
  if (ratio === undefined) {
    ctx.comment('Ratio from control: ns = -(1 - 1/R), with 1/R = 2^-log2(R)');
    ns = ctx.alloc('ns', { cls: 'coreReg', lifetime: 'sample' });
    emit('log2', ratioOp);
    emit('neg', ACC);
    emit('addsi', ACC, { imm: s15(-Math.log2(COMP_RATIO_MAX) / 32 - EXP2_GUARD) });
    emit('exp2', ACC);
    emit('addsi', ACC, { imm: -EXP2_GUARD_FACTOR });
    emit('cpy_cc', ns, ACC);
  }
  let mk: Operand | undefined;
  if (makeupDb === undefined) {
    ctx.comment('Makeup from control: its doublings, added to the gain exponent');
    mk = ctx.alloc('mk', { cls: 'coreReg', lifetime: 'sample' });
    emitDbExponent(emit, makeupOp, COMP_MAKEUP_MAX);
    emit('cpy_cc', mk, ACC);
  }
  if (attackMs === undefined) {
    ctx.comment('Attack from control: step = 1 / (attack in samples + 0.5)');
    emitTimeStep(emit, attackOp, (COMP_ATTACK_MAX * fs) / 1000);
    emit('cpy_cc', kAttReg, ACC);
  }
  if (releaseMs === undefined) {
    ctx.comment('Release from control: step = 1 / (release in samples + 0.5)');
    emitTimeStep(emit, releaseOp, (COMP_RELEASE_MAX * fs) / 1000);
    emit('subs', kAttReg, ACC);
    emit('cpy_cc', kDiffReg, ACC);
  } else if (attackMs === undefined) {
    // kRel waits in a preset MREG (core registers are scarcer): CPY_CM (IS p.23), then kAtt - kRel.
    const kRelM = ctx.alloc('krel', { cls: 'mreg', lifetime: 'persistent' });
    ctx.preset(kRelM, envCoefficient(releaseMs, fs), 'S.31');
    emit('cpy_cm', kDiffReg, kRelM);
    emit('subs', kAttReg, kDiffReg);
    emit('cpy_cc', kDiffReg, ACC);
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
  if (ns) emit('multrr', ACC, ns);
  else emit('multri', ACC, { imm: s15(-(1 - 1 / ratio!)) });
  if (mk) {
    const shift = headroomShift(COMP_MAKEUP_MAX);
    emit('adds', ACC, mk);
    emit('addsi', ACC, { imm: s15(-shift / 32 - EXP2_GUARD) });
    emit('exp2', ACC);
    emit('multrr', ACC, input);
    emit('sls', ACC, { imm: shift });
  } else {
    emit('addsi', ACC, { imm: -EXP2_GUARD });
    emit('exp2', ACC);
    emit('multrr', ACC, input);
    emitScale(emit, ACC, dbToRatio(makeupDb!));
  }
  emit('cpy_cc', out, ACC);
}
