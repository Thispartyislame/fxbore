// Instructions cited to "FX Core Instruction Set" v1.2 (IS), by page; see ../dyn-chainsaw/stages.ts for each step.
//
// VOICING: every frequency, gain and Q below is our own choice, made by ear and by measurement in the emulator,
// "in the spirit of" modern scooped high-gain metal distortion. None of it is copied from a circuit, schematic or
// another product; we had no source we could cite for the values of any particular pedal.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import { dcK } from '../filter-dcblock/codegen.ts';
import { svfF } from '../dyn-chainsaw/codegen.ts';
import {
  bandIsFlat,
  driveShift,
  EQ_SHIFT,
  emitDrive,
  emitGain,
  emitLevel,
  emitLowPass,
  emitPeak,
  emitShelf,
  emitSoftClip,
  lpK,
} from '../dyn-chainsaw/stages.ts';

/** Gain of EACH of the two clipping stages: +3 dB at Distortion 0% up to +36 dB at 100% (+6 to +72 dB). */
export const METAL_STAGE_DB_MIN = 3;
export const METAL_STAGE_DB_SPAN = 33;
/** One-pole high-pass before the clipper: cuts the lows hard before distortion, so palm mutes stay tight. */
export const METAL_PRE_HP_HZ = 250;
export const METAL_INTER_LP_HZ = 6000;
export const METAL_POST_LP_HZ = 7500;
/**
 * DC blocker after the clippers (ADR-030). A plucked low note comes out of the two clipping stages lopsided: its
 * average sits well away from 0 and follows the note (-0.16 at the defaults, -0.44 with Low at 100%, because the Low
 * shelf boosts it too). That is heard as a thump at each note and makes one side of the wave clip first.
 */
export const METAL_DC_HZ = 10;
/** Shelf corners of Low and High. */
export const METAL_LOW_HZ = 120;
export const METAL_HIGH_HZ = 3000;
/** Mid Frequency range and the mid band's q = 1/Q (Q = 1.43). */
export const METAL_MID_MIN_HZ = 200;
export const METAL_MID_MAX_HZ = 5000;
export const METAL_MID_Q = 0.7;
/** Highest usable mid centre, as a fraction of the sample rate: keeps F = 2 sin(pi f / fs) below 1 (S.15). */
export const METAL_MID_LIMIT = 1 / 6.5;

/** The mid centre the block really uses for a setting at `fs` (capped at fs / 6.5 for low sample rates). */
export function metalMidHz(hz: number, fs: number): number {
  return Math.min(Math.max(METAL_MID_MIN_HZ, Math.min(METAL_MID_MAX_HZ, hz)), METAL_MID_LIMIT * fs);
}

/**
 * Mid Frequency from a pot: the register holds f / 5000 (lowering's normalization for Hz, see shared/fx.ts).
 *   F0 = 2 pi f / fs:       emitScale(reg, 2 pi 5000 / fs) (MULTRI, or MULTRI + SLS where that is 1 or more;
 *                           SLS saturates, IS p.21, p.16, which caps F0 just under 1 at low sample rates)
 *   F = F0 - F0^3 / 24:     CPY_CC f, ACC32; MULTRR f, f; MULTRI ACC32, -1/24; MULTRR ACC32, f; ADDS ACC32, f;
 *                           CPY_CC f, ACC32 (IS p.23, p.20, p.21, p.20, p.14, p.23)
 * The cubic is the start of the series of 2 sin(F0 / 2); its error is below F0^5 / 1920, at most 6e-5 at 5 kHz
 * and 48 kHz (the centre lands within 0.01% of the set frequency).
 */
export function emitMidF(
  emit: (op: string, ...a: Operand[]) => void,
  reg: Operand,
  f: Operand,
  fs: number,
): void {
  emitScale(emit, reg, (2 * Math.PI * METAL_MID_MAX_HZ) / fs);
  emit('cpy_cc', f, ACC);
  emit('multrr', f, f);
  emit('multri', ACC, { imm: -1 / 24 });
  emit('multrr', ACC, f);
  emit('adds', ACC, f);
  emit('cpy_cc', f, ACC);
}

/**
 * Scooped metal distortion:
 *   In -> high-pass 250 Hz -> x stage gain -> soft clip -> low-pass 6 kHz -> x stage gain -> soft clip
 *      -> low-pass 7.5 kHz -> DC blocker 10 Hz -> (to 1/32 scale) -> Low shelf 120 Hz -> Mid peak (sweepable)
 *      -> High shelf 3 kHz -> x Level -> (back to full scale) -> Out
 * The DC blocker is filter.dcblock's (SUBS post, dc; MULTRI ACC32, k; ADDS ACC32, dc; CPY_CC dc, ACC32; SUBS post, dc;
 * IS p.15, p.21, p.14, p.23): 5 instructions and one persistent register.
 * Same stages as dyn.chainsaw (stages.ts); the mid band's F comes from emitMidF when Mid Frequency is bound.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const emit = emitter(ctx);
  const shift = driveShift(METAL_STAGE_DB_MIN + METAL_STAGE_DB_SPAN);
  const pre = ctx.alloc('pre', { cls: 'coreReg', lifetime: 'persistent' });
  const inter = ctx.alloc('inter', { cls: 'coreReg', lifetime: 'persistent' });
  const post = ctx.alloc('post', { cls: 'coreReg', lifetime: 'persistent' });
  const u = ctx.alloc('u', { cls: 'coreReg', lifetime: 'sample' });
  const x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });

  ctx.comment('Scooped metal: tighten, two clipping stages');
  const gain = emitDrive(
    emit,
    ctx.param('drive'),
    () => ctx.alloc('g', { cls: 'coreReg', lifetime: 'sample' }),
    METAL_STAGE_DB_MIN,
    METAL_STAGE_DB_SPAN,
    shift,
  );
  emitLowPass(emit, input, pre, lpK(METAL_PRE_HP_HZ, fs));
  emit('subs', input, pre);
  emitGain(emit, ACC, gain, shift);
  emitSoftClip(emit, u);
  emit('cpy_cc', u, ACC);
  emitLowPass(emit, u, inter, lpK(METAL_INTER_LP_HZ, fs));
  emitGain(emit, ACC, gain, shift);
  emitSoftClip(emit, u);
  emit('cpy_cc', u, ACC);
  emitLowPass(emit, u, post, lpK(METAL_POST_LP_HZ, fs));
  const dc = ctx.alloc('dc', { cls: 'coreReg', lifetime: 'persistent' });
  emit('subs', post, dc);
  emit('multri', ACC, { imm: s15(dcK(METAL_DC_HZ, fs)) });
  emit('adds', ACC, dc);
  emit('cpy_cc', dc, ACC);
  emit('subs', post, dc);
  emit('multri', ACC, { imm: 1 / 2 ** EQ_SHIFT });
  emit('cpy_cc', x, ACC);

  const low = ctx.param('low');
  if (!bandIsFlat(low)) {
    ctx.comment(`Low: shelf below ${METAL_LOW_HZ} Hz`);
    emitShelf(
      emit,
      'low',
      x,
      u,
      ctx.alloc('low.lp', { cls: 'coreReg', lifetime: 'persistent' }),
      METAL_LOW_HZ,
      fs,
      low,
    );
  }
  const mid = ctx.param('mid');
  if (!bandIsFlat(mid)) {
    const fp = ctx.param('freq');
    let f: Operand | number;
    if (isImm(fp)) {
      const hz = metalMidHz(fp.imm, fs);
      ctx.comment(`Mid: peak at ${Math.round(hz)} Hz`);
      f = svfF(hz, fs);
    } else {
      ctx.comment('Mid: peak at the frequency a control sets');
      f = ctx.alloc('f', { cls: 'coreReg', lifetime: 'sample' });
      emitMidF(emit, fp, f, fs);
    }
    const lp = ctx.alloc('mid.lp', { cls: 'coreReg', lifetime: 'persistent' });
    const bp = ctx.alloc('mid.bp', { cls: 'coreReg', lifetime: 'persistent' });
    emitPeak(emit, x, u, lp, bp, f, METAL_MID_Q, mid);
  }
  const high = ctx.param('high');
  if (!bandIsFlat(high)) {
    ctx.comment(`High: shelf above ${METAL_HIGH_HZ} Hz`);
    emitShelf(
      emit,
      'high',
      x,
      u,
      ctx.alloc('high.lp', { cls: 'coreReg', lifetime: 'persistent' }),
      METAL_HIGH_HZ,
      fs,
      high,
    );
  }
  emitLevel(emit, x, ctx.param('level'));
  emit('cpy_cc', out, ACC);
}
