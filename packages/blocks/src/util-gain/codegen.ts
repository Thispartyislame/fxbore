// UNVERIFIED: semantics pending A1 review against the FXCore manual
import type { CodegenContext } from '@fxstudio/contracts';

const ACC = { phys: 'ACC32' } as const;

/**
 * out = in * amount. Lowering hands `amount` over as a linear ratio (dB already converted).
 * A constant amount uses the multiply-by-immediate form; a bound amount multiplies two registers.
 * UNVERIFIED: whether the immediate form accepts ratios above 1.0 (boost) must be checked by A1.
 */
export function codegen(ctx: CodegenContext): void {
  const amount = ctx.param('amount');
  const input = ctx.input('in');
  ctx.comment('Gain: out = in * amount');
  if ('imm' in amount) ctx.emit('multri', input, amount);
  else ctx.emit('multrr', input, amount);
  ctx.emit('cpy_cc', ctx.output('out'), ACC);
}
