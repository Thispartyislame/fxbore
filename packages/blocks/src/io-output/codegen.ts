// Instructions cited to "FX Core Instruction Set" v1.2 (IS): CPY_SC SFR, CREG (p.24); OUT0/OUT1 are SFRs 4/5 (p.40).
import type { CodegenContext } from '@fxstudio/contracts';

/** Copies this block's two input wires to the audio output registers. */
export function codegen(ctx: CodegenContext): void {
  ctx.comment('Output: write left and right audio out');
  ctx.emit('cpy_sc', { phys: 'OUT0' }, ctx.input('l'));
  ctx.emit('cpy_sc', { phys: 'OUT1' }, ctx.input('r'));
}
