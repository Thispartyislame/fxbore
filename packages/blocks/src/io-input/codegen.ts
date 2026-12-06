// UNVERIFIED: semantics pending A1 review against the FXCore manual
import type { CodegenContext } from '@fxstudio/contracts';

/** Copies the two audio input registers into this block's output wires. */
export function codegen(ctx: CodegenContext): void {
  ctx.comment('Input: read left and right audio in');
  ctx.emit('cpy_cs', ctx.output('l'), { phys: 'IN0' });
  ctx.emit('cpy_cs', ctx.output('r'), { phys: 'IN1' });
}
