// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, msToSamples } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

export const VIB_DEPTH_MIN_MS = 0.1;
export const VIB_DEPTH_MAX_MS = 5;

/**
 * Vibrato: only the moving-delay copy of the input, with no dry sound, so the pitch bends up and down.
 *   WRDEL line, in        (IS p.27) write the input at the head of the line
 *   WRDLD R15, D          (IS p.28) R15[30:16] = depth in samples, R15[31] = 0, as CHR requires (IS p.37)
 *   CHR LFOn, line        (IS p.37) ACC32 = the line read at a delay that follows the LFO's positive sine
 *                                   (SIN = POS = 0, IS p.41) between 0 and D samples
 *   CPY_CC out, ACC32     (IS p.23)
 * The line holds D + 2 words: CHR needs the depth to be less than the line length (IS p.37).
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const depthMs = Number(ctx.paramValue('depth') ?? 1);
  const d = Math.max(1, Math.min(msToSamples(VIB_DEPTH_MAX_MS, fs), msToSamples(depthMs, fs)));
  const lfo = setupLfo(ctx, ctx.param('rate'));
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  ctx.comment(`Vibrato: delay swings between 0 and ${d} samples`);
  ctx.emit('wrdel', line, input);
  ctx.emit('wrdld', { phys: 'R15' }, { imm: d });
  ctx.emit('chr', lfo.sel, line);
  ctx.emit('cpy_cc', out, ACC);
}
