// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitShape, type Taper, emitter } from '../shared/fx.ts';
import { chipIndex } from '../shared/numbering.ts';

/**
 * Reads pot `index` (Pot 1..6 for the user; the chip's POT0..POT5) and outputs a control value in 0..1.
 * POTn_SMTH is S.31 with S = 0 and POTn is S.12 in the 13 MSBs (IS p.40), so both read as a fraction in [0, 1)
 * through CPY_CS (IS p.23). Taper, min/max and invert use the shared `emitShape` (MULTRR, ADDSI, MULTRI, SLS,
 * CPY_CC; pages cited there). Min and max are limited to 0..1 by the param ranges.
 */
export function codegen(ctx: CodegenContext): void {
  const potNumber = chipIndex(ctx.paramValue('index'), 6) + 1; // user number 1..6 (v2)
  const index = potNumber - 1; // chip pot POT0..POT5 (IS p.40)
  const taper = String(ctx.paramValue('taper') ?? 'linear') as Taper;
  const smooth = ctx.paramValue('smooth') !== false;
  const invert = ctx.paramValue('invert') === true;
  const lo = Number(ctx.paramValue('min') ?? 0);
  const hi = Number(ctx.paramValue('max') ?? 1);
  const pot = { phys: `POT${index}${smooth ? '_SMTH' : ''}` };
  const out = ctx.output('out');
  ctx.comment(`Pot ${potNumber} (POT${index}): ${taper} taper, ${lo} to ${hi}${invert ? ', inverted' : ''}`);
  const identity = taper === 'linear' && !invert && lo === 0 && hi === 1;
  if (identity) {
    ctx.emit('cpy_cs', out, pot);
    return;
  }
  ctx.emit('cpy_cs', ACC, pot);
  emitShape(emitter(ctx), ACC, out, { lo, hi, taper, invert });
}
