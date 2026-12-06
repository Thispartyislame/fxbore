// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

/**
 * Tremolo: out = in - in * depth * q, with q = (1 - sin) / 2 in 0..1, so the volume dips by `depth` once per
 * LFO cycle and never needs a +1.0 constant (S.15 can't hold it).
 *   CPY_CS ACC32, LFOn_S        (IS p.23; LFOn_S, IS p.41)
 *   MULTRI ACC32, -0.5          (IS p.21)            -> -sin/2
 *   ADDSI ACC32, 0.5            (IS p.15)            -> q
 *   MULTRI ACC32, depth  or MULTRR ACC32, depthReg (IS p.21 / p.20)
 *   MULTRR in, ACC32            (IS p.20)            -> in * depth * q
 *   SUBS in, ACC32              (IS p.15, saturating)
 *   CPY_CC out, ACC32           (IS p.23)
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const depth = ctx.param('depth');
  const lfo = setupLfo(ctx, ctx.param('rate'));
  if (isImm(depth) && depth.imm <= 0) {
    ctx.comment('Tremolo: depth 0, pass through');
    ctx.emit('cpy_cc', out, input);
    return;
  }
  ctx.comment('Tremolo: out = in * (1 - depth * (1 - sin) / 2)');
  ctx.emit('cpy_cs', ACC, lfo.sin);
  ctx.emit('multri', ACC, { imm: -0.5 });
  ctx.emit('addsi', ACC, { imm: 0.5 });
  if (isImm(depth)) ctx.emit('multri', ACC, { imm: s15(depth.imm / 100) });
  else ctx.emit('multrr', ACC, depth);
  ctx.emit('multrr', input, ACC);
  ctx.emit('subs', input, ACC);
  ctx.emit('cpy_cc', out, ACC);
}
