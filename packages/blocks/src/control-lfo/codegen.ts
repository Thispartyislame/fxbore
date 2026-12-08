// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { boundAsRate, choiceIndex, emitPick, emitZones } from '../shared/bound.ts';
import { ACC, emitter } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

boundAsRate('control.lfo', 'rate'); // Speed on a control: emitRateShape (bound.ts)

/**
 * Control LFO, output 0..1: out = (wave + 1) / 2.
 *   CPY_CS ACC32, LFOn_S (or LFOn_C)  (IS p.23, p.41; -1..+1 S.31, DS_V1 p.13)
 *   MULTRI ACC32, 0.5                  (IS p.21)
 *   ADDSI ACC32, 0.5                   (IS p.15, saturating)
 *   CPY_CC out, ACC32                  (IS p.23)
 * Phase on a control (a switch: off = sine, on = cosine; a pot: lower / upper half): emitZones (5 instructions,
 * 1 register), CPY_CS c, LFOn_C; CPY_CS ACC32, LFOn_S; then emitPick (XOR/AND/XOR, IS p.31, p.30). +9
 * instructions, +2 core registers.
 */
export function codegen(ctx: CodegenContext): void {
  const idx = choiceIndex(ctx, 'waveform', ['sine', 'cosine']);
  const waveform = idx === undefined ? 'sine or cosine, from a control' : idx === 1 ? 'cosine' : 'sine';
  const out = ctx.output('out');
  const lfo = setupLfo(ctx, ctx.param('rate'));
  ctx.comment(`LFO (${waveform}) scaled to 0..1`);
  if (idx === undefined) {
    const emit = emitter(ctx);
    const [below] = emitZones(ctx, emit, ctx.param('waveform'), 2, 'phase');
    const c = ctx.alloc('cos', { cls: 'coreReg', lifetime: 'sample' });
    ctx.emit('cpy_cs', c, lfo.cos);
    ctx.emit('cpy_cs', ACC, lfo.sin);
    emitPick(emit, below!, ACC, c);
  } else ctx.emit('cpy_cs', ACC, idx === 1 ? lfo.cos : lfo.sin);
  ctx.emit('multri', ACC, { imm: 0.5 });
  ctx.emit('addsi', ACC, { imm: 0.5 });
  ctx.emit('cpy_cc', out, ACC);
}
