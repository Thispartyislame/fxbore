// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { boundAsRate, emitPick, emitZones } from '../shared/bound.ts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

boundAsRate('mod.tremolo', 'rate'); // Speed on a control: emitRateShape (bound.ts)

/** The Shape options in order (index = option index of a bound Shape). */
export const TREM_SHAPES = ['sine', 'square'] as const;
/**
 * (1 + 2^-11) / 2 as an S.15 immediate: 16392 / 32768, written half a step above because the assembler
 * truncates immediates (q15, ADR-012). MULTRI depth by it, then SLS 1, gives g = depth * (1 + 2^-11), which
 * saturates at 0x7FFFFFFF (IS p.16) for the top of a pot (4095/4096: 12-bit ADC, DS_V1 p.21-22; IS p.40), a
 * switch or a wire at full (0x7FFFFFFF), and an LFO near its peak.
 */
export const SQUARE_FULL_SCALE = 16392.5 / 32768;

/**
 * Tremolo: out = in - in * depth * q, so the volume dips by `depth` once per LFO cycle and never needs a +1.0
 * constant (S.15 can't hold it).
 * Smooth (sine): q = (1 - sin) / 2 in 0..1.
 *   CPY_CS ACC32, LFOn_S        (IS p.23; LFOn_S, IS p.41)
 *   MULTRI ACC32, -0.5          (IS p.21)            -> -sin/2
 *   ADDSI ACC32, 0.5            (IS p.15)            -> q
 *   MULTRI ACC32, depth  or MULTRR ACC32, depthReg (IS p.21 / p.20)
 *   MULTRR in, ACC32            (IS p.20)            -> in * depth * q
 *   SUBS in, ACC32              (IS p.15, saturating)
 *   CPY_CC out, ACC32           (IS p.23)
 * Square (hard on/off): q = 1 while the LFO's sine is negative, 0 while it is zero or positive, so the sound is
 * off for half of each cycle (DS_V1 p.13: LFOn_S runs from -1.0 to +1.0; its sign is set for half the cycle).
 *   CPY_CS ACC32, LFOn_S        (IS p.23)
 *   SRA ACC32, 31               (IS p.17: the sign bit fills every bit) -> all ones while sin < 0, else 0
 *   AND ACC32, in               (IS p.30)            -> in while off, 0 while on
 *   MULTRI ACC32, depth         (IS p.21); left out at a fixed depth of 100%, so the off half is exactly
 *                               in - in = 0 (MULTRI can't hold 1.0)
 *   SUBS in, ACC32              (IS p.15)            -> 0 (off half, 100%) or in exactly (on half)
 *   CPY_CC out, ACC32           (IS p.23)
 * Square with Depth on a control (register d, 0..1):
 *   MULTRI d, (1 + 2^-11) / 2; SLS ACC32, 1   (IS p.21, p.16)  g = d * (1 + 2^-11), saturating at 0x7FFFFFFF
 *   INV ACC32; CPY_CC t, ACC32  (IS p.30, p.23)      -> t = -g - 2^-31: exactly -1.0 when g saturated
 *   CPY_CS ACC32, LFOn_S; SRA ACC32, 31; AND ACC32, in   -> in while off, 0 while on
 *   MULTRR ACC32, t             (IS p.20)            -> -(in * g), exactly -in at full depth
 *   NEG ACC32                   (IS p.21)            -> the amount to take away, exactly in at full depth
 *   SUBS in, ACC32; CPY_CC out, ACC32
 *   So full depth on any control is exactly silent (in - in = 0), never a small inverted copy. Before, the
 *   product in * d was scaled by 1 + 2^-12 after the multiply: a switch or a wire at full (d = 1 - 2^-31)
 *   overshot by 2^-12 and left the off half at -72 dB with its sign flipped, and the top of a pot left -144 dB.
 *   The one exception is an input of exactly -1.0, where MULTRR saturates (-1.0 x -1.0, IS p.20): 1 LSB is left.
 *   +3 instructions and +1 core register against the old bound path.
 * Shape on a control (2 zones, emitZones: 5 instructions, 1 register): the square term is computed and kept
 * in a register, then the sine term, and emitPick (3 instructions, IS p.30-31) keeps one before the SUBS, so
 * each choice is bit-exact against the fixed shape. Against Smooth: +11 instructions, +2 registers with a fixed
 * Depth, +13 with Depth on a control.
 */
export function codegen(ctx: CodegenContext): void {
  const input = ctx.input('in');
  const out = ctx.output('out');
  const depth = ctx.param('depth');
  const shapeValue = ctx.paramValue('shape');
  const shapeBound = shapeValue === undefined;
  const square = shapeValue === 'square';
  const lfo = setupLfo(ctx, ctx.param('rate'));
  if (isImm(depth) && depth.imm <= 0) {
    ctx.comment('Tremolo: depth 0, pass through');
    ctx.emit('cpy_cc', out, input);
    return;
  }
  const applyDepth = (full: boolean) => {
    if (!isImm(depth)) ctx.emit('multrr', ACC, depth);
    else if (!full || depth.imm < 100) ctx.emit('multri', ACC, { imm: s15(depth.imm / 100) });
  };
  const squareTerm = () => {
    if (!isImm(depth)) {
      // Full depth (pot top, switch or wire at full, LFO peak) saturates g, and INV(0x7FFFFFFF) is exactly -1.0.
      const t: Operand = ctx.alloc('squaredepth', { cls: 'coreReg', lifetime: 'sample' });
      ctx.emit('multri', depth, { imm: SQUARE_FULL_SCALE });
      ctx.emit('sls', ACC, { imm: 1 });
      ctx.emit('inv', ACC);
      ctx.emit('cpy_cc', t, ACC);
      ctx.emit('cpy_cs', ACC, lfo.sin);
      ctx.emit('sra', ACC, { imm: 31 });
      ctx.emit('and', ACC, input);
      ctx.emit('multrr', ACC, t);
      ctx.emit('neg', ACC);
      return;
    }
    ctx.emit('cpy_cs', ACC, lfo.sin);
    ctx.emit('sra', ACC, { imm: 31 });
    ctx.emit('and', ACC, input);
    applyDepth(true);
  };
  const sineTerm = () => {
    ctx.emit('cpy_cs', ACC, lfo.sin);
    ctx.emit('multri', ACC, { imm: -0.5 });
    ctx.emit('addsi', ACC, { imm: 0.5 });
    applyDepth(false);
    ctx.emit('multrr', input, ACC);
  };
  if (shapeBound) {
    ctx.comment('Tremolo: shape from control, smooth (sine) or square (hard on/off)');
    const [mask] = emitZones(ctx, emitter(ctx), ctx.param('shape'), TREM_SHAPES.length, 'shape');
    const sq: Operand = ctx.alloc('square', { cls: 'coreReg', lifetime: 'sample' });
    squareTerm();
    ctx.emit('cpy_cc', sq, ACC);
    sineTerm();
    emitPick(emitter(ctx), mask!, ACC, sq);
  } else if (square) {
    ctx.comment('Tremolo: square, out = in, or in * (1 - depth) while the LFO is negative');
    squareTerm();
  } else {
    ctx.comment('Tremolo: out = in * (1 - depth * (1 - sin) / 2)');
    sineTerm();
  }
  ctx.emit('subs', input, ACC);
  ctx.emit('cpy_cc', out, ACC);
}
