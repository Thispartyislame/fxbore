// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, dbToRatio, emitScale, emitter } from '../shared/fx.ts';

export const ATTACK_MIN_MS = 0.5;
export const ATTACK_MAX_MS = 200;
export const RELEASE_MIN_MS = 10;
export const RELEASE_MAX_MS = 3000;

/** Per-sample smoothing step for a time constant of `ms`: 1 - e^(-1 / (ms/1000 * fs)) (IS p.45 form). */
export function envCoefficient(ms: number, fs: number): number {
  return 1 - Math.exp(-1000 / (ms * fs));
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
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const attackMs = clamp(Number(ctx.paramValue('attack') ?? 5), ATTACK_MIN_MS, ATTACK_MAX_MS);
  const releaseMs = clamp(Number(ctx.paramValue('release') ?? 150), RELEASE_MIN_MS, RELEASE_MAX_MS);
  const gainDb = Number(ctx.paramValue('gain') ?? 0);
  const kAtt = envCoefficient(attackMs, fs);
  const kRel = envCoefficient(releaseMs, fs);
  const input = ctx.input('in');
  const out = ctx.output('out');
  const env = ctx.alloc('env', { cls: 'coreReg', lifetime: 'persistent' });
  const d = ctx.alloc('d', { cls: 'coreReg', lifetime: 'sample' });
  const kAttReg = ctx.alloc('katt', { cls: 'coreReg', lifetime: 'persistent' });
  const kDiffReg = ctx.alloc('kdiff', { cls: 'coreReg', lifetime: 'persistent' });
  ctx.preset(env, 0, 'S.31');
  ctx.preset(kAttReg, kAtt, 'S.31');
  ctx.preset(kDiffReg, kAtt - kRel, 'S.31');
  const emit = emitter(ctx);

  ctx.comment(`Envelope follower: attack ${attackMs} ms, release ${releaseMs} ms`);
  emit('abs', input);
  emit('subs', ACC, env);
  emit('cpy_cc', d, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('and', ACC, kDiffReg);
  emit('subs', kAttReg, ACC);
  emit('multrr', ACC, d);
  emit('adds', ACC, env);
  emit('cpy_cc', env, ACC);
  emitScale(emit, ACC, dbToRatio(gainDb));
  emit('cpy_cc', out, ACC);
}
