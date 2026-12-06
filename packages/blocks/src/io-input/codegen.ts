// Instructions cited to "FX Core Instruction Set" v1.2 (IS): CPY_CS CREGNA, SFR (p.23); IN0/IN1 are SFRs 0/1 (p.40).
import type { CodegenContext } from '@fxstudio/contracts';

/** Copies the two audio input registers into this block's output wires. */
export function codegen(ctx: CodegenContext): void {
  ctx.comment('Input: read left and right audio in');
  ctx.emit('cpy_cs', ctx.output('l'), { phys: 'IN0' });
  ctx.emit('cpy_cs', ctx.output('r'), { phys: 'IN1' });
}
