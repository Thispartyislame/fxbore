// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15, type Emit } from '../shared/fx.ts';

/** Equal-power pan law at pan p in -1..1: left = cos(theta), right = sin(theta), theta = (p + 1) * pi / 4. */
export function panGains(p: number): { left: number; right: number } {
  const th = ((Math.min(1, Math.max(-1, p)) + 1) * Math.PI) / 4;
  return { left: Math.cos(th), right: Math.sin(th) };
}

/** The cubic used for a controlled pan: sin(pi/2 * u) ~ 1.5u - 0.5u^3 for u in 0..1 (within 0.02). */
export function panCurve(u: number): number {
  return 1.5 * u - 0.5 * u * u * u;
}

/**
 * Pan and phase invert: one mono input, a left and a right output, each with its own polarity switch.
 * Constant pan: equal-power gains as S.15 immediates: MULTRI in, +-g (IS p.21; -1.0 is exact in S.15) and
 * CPY_CC out, ACC32 (IS p.23). A gain of exactly 1 without inversion is a plain CPY_CC.
 * Controlled pan (register p in -1..1): u = (p + 1) / 2 for the right side and 1 - u for the left, through the
 * cubic 1.5u - 0.5u^3 (within 0.02 of the sine law, about 0.25 dB at the centre):
 *   MULTRI p, +-0.5; ADDSI ACC32, 0.5; CPY_CC u, ACC32                   (IS p.21, p.15, p.23)
 *   MULTRR u, u; MULTRI ACC32, -0.25; ADDSI ACC32, 0.75; MULTRR ACC32, u; SLS ACC32, 1   (IS p.20, p.21, p.15, p.16)
 *   MULTRR ACC32, in; [NEG ACC32]; CPY_CC out, ACC32                    (IS p.20, p.21, p.23)
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const outL = ctx.output('l');
  const outR = ctx.output('r');
  const pan = ctx.param('pan');
  const invL = ctx.paramValue('invertL') === true;
  const invR = ctx.paramValue('invertR') === true;
  const emit = emitter(ctx);

  if (isImm(pan)) {
    const g = panGains(pan.imm / 100);
    ctx.comment(`Pan ${pan.imm}%: left x ${g.left.toFixed(4)}, right x ${g.right.toFixed(4)}`);
    side(emit, input, outL, g.left, invL);
    side(emit, input, outR, g.right, invR);
    return;
  }
  const u = ctx.alloc('u', { cls: 'coreReg', lifetime: 'sample' });
  ctx.comment('Pan from control: equal-power curve');
  for (const [sign, out, inv] of [
    [-0.5, outL, invL],
    [0.5, outR, invR],
  ] as const) {
    emit('multri', pan, { imm: sign });
    emit('addsi', ACC, { imm: 0.5 });
    emit('cpy_cc', u, ACC);
    emit('multrr', u, u);
    emit('multri', ACC, { imm: -0.25 });
    emit('addsi', ACC, { imm: 0.75 });
    emit('multrr', ACC, u);
    emit('sls', ACC, { imm: 1 });
    emit('multrr', ACC, input);
    if (inv) emit('neg', ACC);
    emit('cpy_cc', out, ACC);
  }
}

function side(emit: Emit, input: Operand, out: Operand, g: number, invert: boolean): void {
  if (g >= 1 - 1e-12 && !invert) {
    emit('cpy_cc', out, input);
    return;
  }
  emit('multri', input, { imm: invert ? -Math.min(1, g) : s15(g) });
  emit('cpy_cc', out, ACC);
}
