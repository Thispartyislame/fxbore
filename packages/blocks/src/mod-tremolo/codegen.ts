// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { boundAsRate, emitPick, emitZones } from '../shared/bound.ts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';
import { easeK, emitEase } from '../shared/ease.ts';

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
 * How long the square's volume takes to move between full and off, 10 % to 90 % (ADR-028). An instant cut of a
 * sustained note is heard as a click at every edge; a couple of milliseconds still sounds like a hard chop.
 */
export const SQUARE_EDGE_MS = 2;
/** Coefficient of each of the two one-poles (emitEase) whose 10-90 % time is SQUARE_EDGE_MS. */
export function squareEdgeK(fs: number): number {
  return easeK(SQUARE_EDGE_MS, fs);
}
/** The 32-bit pattern the assembler makes of an S.31 fraction (truncate(v * (2^31 - 1)), ADR-012). */
function s31Bits(v: number): number {
  return Math.trunc(v * 0x7fffffff) >>> 0;
}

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
 * Square (fast on/off): the volume is full while the LFO's sine is zero or positive and drops by `depth` while it
 * is negative, so the sound is down for half of each cycle (DS_V1 p.13: LFOn_S runs from -1.0 to +1.0; its sign is
 * set for half the cycle). Switching the volume within one sample clicks on a sustained note, so the amount taken
 * away eases between its two levels through two one-poles in a row (emitEase), 10-90 % in SQUARE_EDGE_MS (ADR-028).
 *   CPY_CS ACC32, LFOn_S        (IS p.23)
 *   SRA ACC32, 31               (IS p.17: the sign bit fills every bit) -> all ones while sin < 0, else 0
 *   AND ACC32, top              (IS p.30)  -> the target: top while down, 0 while full. top is a header preset
 *                               (.CREG, IS p.45) holding the depth's exact bit pattern, 0x7FFFFFFF at 100%
 *   8 instructions of emitEase  -> g, the eased target, in ACC32 (registers s1, s2 persistent, preset 0)
 *   MULTRR in, ACC32            (IS p.20)  -> in * g, the amount to take away
 *   SUBS in, ACC32; CPY_CC out, ACC32
 *   At a fixed 100% the off half settles about 1/k steps below 0x7FFFFFFF per stage, so a few dozen 2^-31 of the
 *   input are left: below -140 dB, never inverted. 14 instructions, 3 registers (Smooth: 7, 1).
 * Square with Depth on a control (register d, 0..1):
 *   MULTRI d, (1 + 2^-11) / 2; SLS ACC32, 1; CPY_CC t, ACC32  (IS p.21, p.16, p.23)  t = d * (1 + 2^-11),
 *                               saturating at 0x7FFFFFFF at full depth (pot top, switch or wire at full, LFO peak)
 *   CPY_CS ACC32, LFOn_S; SRA ACC32, 31; AND ACC32, t  -> the target: t while down, 0 while full
 *   then the same easing and subtraction. 17 instructions, 4 registers.
 * Shape on a control (2 zones, emitZones: 5 instructions, 1 register): the square term is computed and kept
 * in a register, then the sine term, and emitPick (3 instructions, IS p.30-31) keeps one before the SUBS, so
 * each choice is bit-exact against the fixed shape. The square's easing runs all the time, so flipping Shape to
 * Square never starts from a stale level.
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
  const applyDepth = () => {
    if (!isImm(depth)) ctx.emit('multrr', ACC, depth);
    else ctx.emit('multri', ACC, { imm: s15(depth.imm / 100) });
  };
  // The square's volume eases over SQUARE_EDGE_MS at each edge (ADR-028): an instant cut of a ringing string clicks.
  const squareTerm = () => {
    const s1 = ctx.alloc('squareease', { cls: 'coreReg', lifetime: 'persistent' });
    const s2 = ctx.alloc('squaregain', { cls: 'coreReg', lifetime: 'persistent' });
    ctx.preset(s1, 0, 'S.31');
    ctx.preset(s2, 0, 'S.31');
    let top: Operand;
    if (!isImm(depth)) {
      // Full depth (pot top, switch or wire at full, LFO peak) saturates it at 0x7FFFFFFF.
      top = ctx.alloc('squaredepth', { cls: 'coreReg', lifetime: 'sample' });
      ctx.emit('multri', depth, { imm: SQUARE_FULL_SCALE });
      ctx.emit('sls', ACC, { imm: 1 });
      ctx.emit('cpy_cc', top, ACC);
    } else {
      // The off level's depth as an exact bit pattern: 100% is 0x7FFFFFFF.
      top = ctx.alloc('squaredepth', { cls: 'coreReg', lifetime: 'persistent' });
      ctx.preset(top, depth.imm >= 100 ? 0x7fffffff : s31Bits(depth.imm / 100), 'int');
    }
    ctx.emit('cpy_cs', ACC, lfo.sin);
    ctx.emit('sra', ACC, { imm: 31 });
    ctx.emit('and', ACC, top);
    emitEase(emitter(ctx), s1, s2, squareEdgeK(ctx.sampleRate));
    ctx.emit('multrr', input, ACC);
  };
  const sineTerm = () => {
    ctx.emit('cpy_cs', ACC, lfo.sin);
    ctx.emit('multri', ACC, { imm: -0.5 });
    ctx.emit('addsi', ACC, { imm: 0.5 });
    applyDepth();
    ctx.emit('multrr', input, ACC);
  };
  if (shapeBound) {
    ctx.comment('Tremolo: shape from control, smooth (sine) or square (fast on/off)');
    const [mask] = emitZones(ctx, emitter(ctx), ctx.param('shape'), TREM_SHAPES.length, 'shape');
    const sq: Operand = ctx.alloc('square', { cls: 'coreReg', lifetime: 'sample' });
    squareTerm();
    ctx.emit('cpy_cc', sq, ACC);
    sineTerm();
    emitPick(emitter(ctx), mask!, ACC, sq);
  } else if (square) {
    ctx.comment(
      'Tremolo: square, out = in, or in * (1 - depth) while the LFO is negative, eased at each edge',
    );
    squareTerm();
  } else {
    ctx.comment('Tremolo: out = in * (1 - depth * (1 - sin) / 2)');
    sineTerm();
  }
  ctx.emit('subs', input, ACC);
  ctx.emit('cpy_cc', out, ACC);
}
