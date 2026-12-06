// UNVERIFIED: semantics pending A1 review against the FXCore manual
import type { CodegenContext } from '@fxstudio/contracts';

const ACC = { phys: 'ACC32' } as const;

/**
 * Reads a pot (0..1), applies the taper, then scales to min..max.
 * - linear:  s = p
 * - log:     s = p * p                (slow start, fast end; feels natural for volume)
 * - antilog: s = 1 - (1 - p)^2        (fast start, slow end)
 * out = min + (max - min) * s. `invert` swaps min and max.
 * The antilog form is computed as max + (min - max) * (1 - p)^2 so it needs no extra register.
 * UNVERIFIED: immediate ranges for the scale/offset forms (values outside -1..1) need A1 review.
 */
export function codegen(ctx: CodegenContext): void {
  const index = Number(ctx.paramValue('index') ?? 0);
  const taper = String(ctx.paramValue('taper') ?? 'linear');
  const smooth = ctx.paramValue('smooth') !== false;
  const invert = ctx.paramValue('invert') === true;
  let lo = Number(ctx.paramValue('min') ?? 0);
  let hi = Number(ctx.paramValue('max') ?? 1);
  if (invert) [lo, hi] = [hi, lo];

  const pot = { phys: `POT${index}${smooth ? '_SMTH' : ''}` };
  ctx.comment(`Pot ${index}: ${taper} taper, ${lo} to ${hi}`);
  ctx.emit('cpy_cs', ACC, pot);

  let scale = hi - lo;
  let offset = lo;
  if (taper === 'log') {
    ctx.emit('multrr', ACC, ACC);
  } else if (taper === 'antilog') {
    ctx.emit('addsi', ACC, { imm: -1 });
    ctx.emit('multrr', ACC, ACC);
    scale = lo - hi;
    offset = hi;
  }
  if (scale !== 1) ctx.emit('multri', ACC, { imm: scale });
  if (offset !== 0) ctx.emit('addsi', ACC, { imm: offset });
  ctx.emit('cpy_cc', ctx.output('out'), ACC);
}
