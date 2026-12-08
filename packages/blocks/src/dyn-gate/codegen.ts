// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { emitTimeStep } from '../shared/bound.ts';
import { envCoefficient } from '../dyn-envelope/codegen.ts';

export const GATE_THRESHOLD_MIN = -80;
export const GATE_THRESHOLD_MAX = -10;
export const GATE_RELEASE_MIN = 5;
export const GATE_RELEASE_MAX = 2000;
/** Time constant of the level detector, ms. */
export const GATE_DETECT_MS = 10;

/** Per-sample decay factor for a release of `ms`: e^(-1 / (ms/1000 * fs)) (IS p.45 form). */
export function releaseFactor(ms: number, fs: number): number {
  return Math.exp(-1000 / (ms * fs));
}

/**
 * Noise gate.
 * 1. Level detector: env follows |x| with a 10 ms smoothing step k:
 *    ABS in; SUBS ACC32, env; MULTRI ACC32, k; ADDS ACC32, env; CPY_CC env, ACC32  (IS p.14, p.15, p.21, p.23)
 * 2. Gain fall: gr = g * r, r = e^(-1/(release * fs)) as an S.31 header preset (precise for long releases):
 *    MULTRR g, r; CPY_CC gr, ACC32                                                  (IS p.20, p.23)
 * 3. Open?: SUBS env, thr; SRA ACC32, 31; INV ACC32; SR ACC32, 1                    (IS p.15, p.17, p.30, p.17)
 *    gives 0x7FFFFFFF (about 1.0) when env >= threshold and 0 when below.
 * 4. g = max(open, gr) = gr + max(open - gr, 0): SUBS ACC32, gr; CPY_CC d, ACC32; SRA ACC32, 31; INV ACC32;
 *    AND ACC32, d; ADDS ACC32, gr; CPY_CC g, ACC32                                   (IS p.15, p.17, p.30, p.14)
 *    So the gate opens at once and closes smoothly over the release time.
 * 5. MULTRR in, ACC32; CPY_CC out, ACC32                                           (IS p.20, p.23)
 *    Release on a control (register = ms / 2000): gr = g - g * k with k = 1 / (N + 0.5) from emitTimeStep
 *    (ADDSI, LOG2, NEG, ADDSI, EXP2; within 0.02% of 1 - r; LOG2/EXP2 rounding UNVERIFIED), then
 *    MULTRR g, ACC32; SUBS g, ACC32; CPY_CC gr, ACC32 (IS p.20, p.15, p.23). Computing g - g * k keeps long
 *    releases exact, where 1 - k as an S.15 immediate could not. +6 instructions, the r register is not needed.
 * The threshold is an S.31 preset for a constant (a ratio, so -80 dB keeps its precision) or the bound register.
 * env and g start at 0 (gate closed).
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const thrParam = ctx.param('threshold');
  const releaseOp = ctx.param('release');
  const releaseMs = isImm(releaseOp)
    ? Math.min(GATE_RELEASE_MAX, Math.max(GATE_RELEASE_MIN, Number(ctx.paramValue('release') ?? 150)))
    : undefined;
  const env = ctx.alloc('env', { cls: 'coreReg', lifetime: 'persistent' });
  const g = ctx.alloc('g', { cls: 'coreReg', lifetime: 'persistent' });
  const r = releaseMs === undefined ? undefined : ctx.alloc('r', { cls: 'coreReg', lifetime: 'persistent' });
  const gr = ctx.alloc('gr', { cls: 'coreReg', lifetime: 'sample' });
  const d = ctx.alloc('d', { cls: 'coreReg', lifetime: 'sample' });
  ctx.preset(env, 0, 'S.31');
  ctx.preset(g, 0, 'S.31');
  if (r) ctx.preset(r, releaseFactor(releaseMs!, fs), 'S.31');
  let thr = thrParam;
  if (isImm(thrParam)) {
    thr = ctx.alloc('thr', { cls: 'coreReg', lifetime: 'persistent' });
    ctx.preset(thr, thrParam.imm, 'S.31');
  }
  const emit = emitter(ctx);

  ctx.comment(`Noise gate: release ${releaseMs === undefined ? 'from control' : `${releaseMs} ms`}`);
  emit('abs', input);
  emit('subs', ACC, env);
  emit('multri', ACC, { imm: s15(envCoefficient(GATE_DETECT_MS, fs)) });
  emit('adds', ACC, env);
  emit('cpy_cc', env, ACC);
  if (r) {
    emit('multrr', g, r);
  } else {
    ctx.comment('Release from control: gr = g - g * step, step = 1 / (release in samples + 0.5)');
    emitTimeStep(emit, releaseOp, (GATE_RELEASE_MAX * fs) / 1000);
    emit('multrr', g, ACC);
    emit('subs', g, ACC);
  }
  emit('cpy_cc', gr, ACC);
  emit('subs', env, thr);
  emit('sra', ACC, { imm: 31 });
  emit('inv', ACC);
  emit('sr', ACC, { imm: 1 });
  emit('subs', ACC, gr);
  emit('cpy_cc', d, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('inv', ACC);
  emit('and', ACC, d);
  emit('adds', ACC, gr);
  emit('cpy_cc', g, ACC);
  emit('multrr', input, ACC);
  emit('cpy_cc', out, ACC);
}
