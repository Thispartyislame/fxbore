// Instructions cited to "FX Core Instruction Set" v1.2 (IS), by page; see stages.ts for each step.
//
// VOICING: every frequency, gain and Q below is our own choice, made by ear and by measurement in the emulator,
// "in the spirit of" the buzzing chainsaw-style distortion. None of it is copied from a circuit, schematic or
// another product; we had no source we could cite for the values of any particular pedal.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter } from '../shared/fx.ts';
import {
  bandIsFlat,
  driveShift,
  EQ_SHIFT,
  emitDrive,
  emitGain,
  emitLevel,
  emitLowPass,
  emitPeak,
  emitSoftClip,
  lpK,
} from './stages.ts';

/** Gain of EACH of the two clipping stages: 0 dB at Drive 0% up to +27 dB at 100% (+54 dB for both). */
export const CHAINSAW_STAGE_DB_MIN = 0;
export const CHAINSAW_STAGE_DB_SPAN = 27;
/** One-pole high-pass before the clipper: thins the lows a little so they don't turn to mud. */
export const CHAINSAW_PRE_HP_HZ = 150;
/** One-pole low-passes between the stages and after the second one: less fizz (and less aliasing). */
export const CHAINSAW_INTER_LP_HZ = 5000;
export const CHAINSAW_POST_LP_HZ = 7000;
/** The three peaking bands (centre Hz, q = 1/Q). */
export const CHAINSAW_BANDS = {
  low: { hz: 100, q: 1 },
  mid: { hz: 650, q: 1 },
  high: { hz: 1600, q: 0.7 },
} as const;

/** Chamberlin SVF coefficient F = 2 sin(pi f / fs). */
export function svfF(hz: number, fs: number): number {
  return 2 * Math.sin((Math.PI * hz) / fs);
}

/**
 * Chainsaw distortion:
 *   In -> high-pass 150 Hz -> x stage gain -> soft clip -> low-pass 5 kHz -> x stage gain -> soft clip
 *      -> low-pass 7 kHz -> (to 1/32 scale) -> Low peak 100 Hz -> Mid peak 650 Hz -> High peak 1.6 kHz
 *      -> x Level -> (back to full scale) -> Out
 * - High-pass: emitLowPass then SUBS in, s (IS p.15): ACC32 = in - lp.
 * - Both stages use the same gain (emitDrive / emitGain; saturating SLS, IS p.16) and soft clip (emitSoftClip).
 * - MULTRI ACC32, 1/32; CPY_CC x, ACC32 (IS p.21, p.23): the EQ runs at 1/32 scale (stages.ts EQ_SHIFT).
 * - Bands: emitPeak (a band set to exactly 0% is left out). Level: emitLevel. CPY_CC out, ACC32.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const emit = emitter(ctx);
  const shift = driveShift(CHAINSAW_STAGE_DB_MIN + CHAINSAW_STAGE_DB_SPAN);
  const pre = ctx.alloc('pre', { cls: 'coreReg', lifetime: 'persistent' });
  const inter = ctx.alloc('inter', { cls: 'coreReg', lifetime: 'persistent' });
  const post = ctx.alloc('post', { cls: 'coreReg', lifetime: 'persistent' });
  const u = ctx.alloc('u', { cls: 'coreReg', lifetime: 'sample' });
  const x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });

  ctx.comment('Chainsaw distortion: tighten, two clipping stages');
  const gain = emitDrive(
    emit,
    ctx.param('drive'),
    () => ctx.alloc('g', { cls: 'coreReg', lifetime: 'sample' }),
    CHAINSAW_STAGE_DB_MIN,
    CHAINSAW_STAGE_DB_SPAN,
    shift,
  );
  emitLowPass(emit, input, pre, lpK(CHAINSAW_PRE_HP_HZ, fs));
  emit('subs', input, pre);
  emitGain(emit, ACC, gain, shift);
  emitSoftClip(emit, u);
  emit('cpy_cc', u, ACC);
  emitLowPass(emit, u, inter, lpK(CHAINSAW_INTER_LP_HZ, fs));
  emitGain(emit, ACC, gain, shift);
  emitSoftClip(emit, u);
  emit('cpy_cc', u, ACC);
  emitLowPass(emit, u, post, lpK(CHAINSAW_POST_LP_HZ, fs));
  emit('multri', ACC, { imm: 1 / 2 ** EQ_SHIFT });
  emit('cpy_cc', x, ACC);

  for (const id of ['low', 'mid', 'high'] as const) {
    const g = ctx.param(id);
    if (bandIsFlat(g)) continue;
    const band = CHAINSAW_BANDS[id];
    ctx.comment(`${id[0]!.toUpperCase()}${id.slice(1)} band: peak at ${band.hz} Hz`);
    const lp = ctx.alloc(`${id}.lp`, { cls: 'coreReg', lifetime: 'persistent' });
    const bp = ctx.alloc(`${id}.bp`, { cls: 'coreReg', lifetime: 'persistent' });
    emitPeak(emit, x, u, lp, bp, svfF(band.hz, fs), band.q, g);
  }
  emitLevel(emit, x, ctx.param('level'));
  emit('cpy_cc', out, ACC);
}
