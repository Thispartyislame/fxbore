// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { boundAsRate, chorusDepth } from '../shared/bound.ts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';
import { emitMix } from '../util-mixer/codegen.ts';

boundAsRate('mod.chorus', 'rate'); // Speed on a control: emitRateShape (bound.ts)

export const DEPTH_MAX_MS = 20;

/**
 * Chorus with the CHR instruction.
 *   WRDEL line, in        (IS p.27) write the input at the head of the line
 *   WRDLD R15, D          (IS p.28) R15[30:16] = depth in samples, R15[31] = 0, as CHR requires (IS p.37)
 *   CHR LFOn, line        (IS p.37) ACC32 = chorus (wet) using the LFO's positive sine (SIN = POS = 0, IS p.41)
 *   then the wet/dry mix (see util.mixer).
 * The line holds D + 2 words: CHR needs the depth to be less than the line length (IS p.37). On a control the
 * WRDLD becomes MULTRI/ADDSI/SR/SL/CPY_CC and the line holds the largest depth (see chorusDepth).
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const mix = ctx.param('mix');
  const depth = chorusDepth(ctx, ctx.param('depth'), DEPTH_MAX_MS, 5);
  const lfo = setupLfo(ctx, ctx.param('rate'));
  const line = ctx.alloc('line', { cls: 'delay', size: depth.size, lifetime: 'persistent' });

  ctx.comment(`Chorus: depth ${depth.label}`);
  ctx.emit('wrdel', line, input);
  depth.emitR15(emitter(ctx));
  ctx.emit('chr', lfo.sel, line);
  if (isImm(mix) && mix.imm >= 100) {
    ctx.emit('cpy_cc', out, ACC);
    return;
  }
  emitMix(emitter(ctx), input, ACC, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
}
