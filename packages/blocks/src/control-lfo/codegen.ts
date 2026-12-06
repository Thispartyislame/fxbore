// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

/**
 * Control LFO, output 0..1: out = (wave + 1) / 2.
 *   CPY_CS ACC32, LFOn_S (or LFOn_C)  (IS p.23, p.41; -1..+1 S.31, DS_V1 p.13)
 *   MULTRI ACC32, 0.5                  (IS p.21)
 *   ADDSI ACC32, 0.5                   (IS p.15, saturating)
 *   CPY_CC out, ACC32                  (IS p.23)
 */
export function codegen(ctx: CodegenContext): void {
  const waveform = String(ctx.paramValue('waveform') ?? 'sine');
  const out = ctx.output('out');
  const lfo = setupLfo(ctx, ctx.param('rate'));
  ctx.comment(`LFO (${waveform}) scaled to 0..1`);
  ctx.emit('cpy_cs', ACC, waveform === 'cosine' ? lfo.cos : lfo.sin);
  ctx.emit('multri', ACC, { imm: 0.5 });
  ctx.emit('addsi', ACC, { imm: 0.5 });
  ctx.emit('cpy_cc', out, ACC);
}
