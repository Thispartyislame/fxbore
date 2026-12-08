// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter, isImm, type Emit } from '../shared/fx.ts';
import { boundAsDbLevel, emitDbGain, emitTimeStep } from '../shared/bound.ts';

export const ATTACK_MIN_MS = 0.5;
export const ATTACK_MAX_MS = 200;
export const RELEASE_MIN_MS = 10;
export const RELEASE_MAX_MS = 3000;
export const ENV_GAIN_MAX_DB = 30;

// Gain is a boost: when controlled it reaches codegen as dB / 30 (bound.ts).
boundAsDbLevel('dyn.envelope', 'gain');

/** Per-sample smoothing step for a time constant of `ms`: 1 - e^(-1 / (ms/1000 * fs)) (IS p.45 form). */
export function envCoefficient(ms: number, fs: number): number {
  return 1 - Math.exp(-1000 / (ms * fs));
}

export interface DetectorSteps {
  kAtt: Operand;
  kDiff: Operand;
  /** Constant times in ms; undefined when on a control. */
  attackMs?: number;
  releaseMs?: number;
  /** Emit the per-sample code for controlled times (nothing when both are constant). */
  emitSteps(): void;
}

/**
 * The attack/release steps of a level detector (here and in dyn.compressor), as registers kAtt and
 * kDiff = kAtt - kRel. Constant times: both are S.31 header presets (ADR-013), no instructions.
 * A time on a control (register = ms / max): its step 1 / (N + 0.5) comes from emitTimeStep each sample
 * (5 instructions, within 0.02% of 1 - e^(-1/N); LOG2/EXP2 rounding UNVERIFIED):
 *   attack:  [step] CPY_CC kAtt, ACC32                                  (IS p.23)
 *   release: [step] SUBS kAtt, ACC32; CPY_CC kDiff, ACC32               (IS p.15, p.23)
 *   constant release next to a controlled attack: kRel waits in a preset MREG (core registers are scarcer):
 *            CPY_CM kDiff, kRel; SUBS kAtt, kDiff; CPY_CC kDiff, ACC32  (IS p.23, p.15)
 */
export function emitDetectorSteps(
  ctx: CodegenContext,
  emit: Emit,
  t: { attackOp: Operand; releaseOp: Operand; attackMax: number; releaseMax: number; min: [number, number] },
): DetectorSteps {
  const fs = ctx.sampleRate;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const attackMs = isImm(t.attackOp) ? clamp(t.attackOp.imm, t.min[0], t.attackMax) : undefined;
  const releaseMs = isImm(t.releaseOp) ? clamp(t.releaseOp.imm, t.min[1], t.releaseMax) : undefined;
  const kAtt = ctx.alloc('katt', {
    cls: 'coreReg',
    lifetime: attackMs === undefined ? 'sample' : 'persistent',
  });
  const computed = attackMs === undefined || releaseMs === undefined;
  const kDiff = ctx.alloc('kdiff', { cls: 'coreReg', lifetime: computed ? 'sample' : 'persistent' });
  return { kAtt, kDiff, attackMs, releaseMs, emitSteps };

  function emitSteps(): void {
    if (attackMs === undefined) {
      ctx.comment('Attack from control: step = 1 / (attack in samples + 0.5)');
      emitTimeStep(emit, t.attackOp, (t.attackMax * fs) / 1000);
      emit('cpy_cc', kAtt, ACC);
    }
    if (releaseMs === undefined) {
      ctx.comment('Release from control: step = 1 / (release in samples + 0.5)');
      emitTimeStep(emit, t.releaseOp, (t.releaseMax * fs) / 1000);
      emit('subs', kAtt, ACC);
      emit('cpy_cc', kDiff, ACC);
    } else if (attackMs === undefined) {
      const kRelM = ctx.alloc('krel', { cls: 'mreg', lifetime: 'persistent' });
      ctx.preset(kRelM, envCoefficient(releaseMs, fs), 'S.31');
      emit('cpy_cm', kDiff, kRelM);
      emit('subs', kAtt, kDiff);
      emit('cpy_cc', kDiff, ACC);
    }
  }
}

/** Header presets for constant steps; call after allocating the block's other registers (order = snapshot). */
export function presetDetectorSteps(ctx: CodegenContext, s: DetectorSteps): void {
  const fs = ctx.sampleRate;
  if (s.attackMs !== undefined) ctx.preset(s.kAtt, envCoefficient(s.attackMs, fs), 'S.31');
  if (s.attackMs !== undefined && s.releaseMs !== undefined) {
    ctx.preset(s.kDiff, envCoefficient(s.attackMs, fs) - envCoefficient(s.releaseMs, fs), 'S.31');
  }
}

/**
 * Envelope follower: env moves towards |x| with the attack step when |x| is above it, the release step when
 * below. No branches: the sign of d = |x| - env picks the step through a bit mask.
 *   ABS in               ACC32 = |x|                                     (IS p.14)
 *   SUBS ACC32, env      d = |x| - env, saturated                        (IS p.15)
 *   CPY_CC d, ACC32                                                      (IS p.23)
 *   SRA ACC32, 31        all ones if d < 0 (falling), 0 if rising         (IS p.17)
 *   AND ACC32, kDiff     kAtt - kRel when falling, 0 when rising          (IS p.30)
 *   SUBS kAtt, ACC32     k = kRel when falling, kAtt when rising           (IS p.15)
 *   MULTRR ACC32, d      k * d                                           (IS p.20)
 *   ADDS ACC32, env; CPY_CC env, ACC32                                   (IS p.14, p.23)
 *   output gain via MULTRI/SLS (emitScale, IS p.21, p.16; saturates at 1.0), CPY_CC out, ACC32
 * kAtt and kDiff are S.31 constants loaded through header presets (ADR-013), so slow releases keep their
 * precision (S.15 immediates could not hold a step of 1/100000).
 * Every setting can follow a control (BINDABILITY.md): Attack/Release through emitDetectorSteps; Gain (dB level
 * m = dB / 30) through emitDbGain on env (MULTRI; ADDSI; EXP2; MULTRR ACC32, env; SLS 5; IS p.21, p.15, p.20,
 * p.16; -0.006 dB).
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const gainOp = ctx.param('gain');
  const gainDb = isImm(gainOp) ? Number(ctx.paramValue('gain') ?? 0) : undefined;
  const emit = emitter(ctx);
  const env = ctx.alloc('env', { cls: 'coreReg', lifetime: 'persistent' });
  const d = ctx.alloc('d', { cls: 'coreReg', lifetime: 'sample' });
  const steps = emitDetectorSteps(ctx, emit, {
    attackOp: ctx.param('attack'),
    releaseOp: ctx.param('release'),
    attackMax: ATTACK_MAX_MS,
    releaseMax: RELEASE_MAX_MS,
    min: [ATTACK_MIN_MS, RELEASE_MIN_MS],
  });
  ctx.preset(env, 0, 'S.31');
  presetDetectorSteps(ctx, steps);
  const say = (v: number | undefined) => (v === undefined ? 'from control' : `${v} ms`);

  ctx.comment(`Envelope follower: attack ${say(steps.attackMs)}, release ${say(steps.releaseMs)}`);
  steps.emitSteps();
  emit('abs', input);
  emit('subs', ACC, env);
  emit('cpy_cc', d, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('and', ACC, steps.kDiff);
  emit('subs', steps.kAtt, ACC);
  emit('multrr', ACC, d);
  emit('adds', ACC, env);
  emit('cpy_cc', env, ACC);
  if (gainDb === undefined) emitDbGain(emit, env, gainOp, ENV_GAIN_MAX_DB, ENV_GAIN_MAX_DB);
  else emitScale(emit, ACC, dbToRatio(gainDb));
  emit('cpy_cc', out, ACC);
}
