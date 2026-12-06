// UNVERIFIED: semantics pending A1 review against the FXCore manual
import type { CodegenContext } from '@fxstudio/contracts';

/** Copies this block's two input wires to the audio output registers. */
export function codegen(ctx: CodegenContext): void {
  ctx.comment('Output: write left and right audio out');
  ctx.emit('cpy_sc', { phys: 'OUT0' }, ctx.input('l'));
  ctx.emit('cpy_sc', { phys: 'OUT1' }, ctx.input('r'));
}
