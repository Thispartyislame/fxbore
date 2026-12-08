// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import {
  boundAsDbLevel,
  choiceIndex,
  DB_PER_DOUBLING,
  EXP2_GUARD,
  emitPick,
  emitScaledPoly,
  emitZones,
  planScaledPoly,
  type ScaledPoly,
} from '../shared/bound.ts';

export const SHELF_FREQ_MIN = 30;
export const SHELF_FREQ_MAX = 10000;
export const SHELF_GAIN_MIN = -15;
export const SHELF_GAIN_MAX = 12;
// Boost / Cut goes both ways: when controlled it reaches codegen as dB / 15 (bound.ts), see codegen.
boundAsDbLevel('filter.shelf', 'gain');

/** Highest usable corner, as a fraction of the sample rate: tan(pi * f / fs) must stay finite. */
export const SHELF_CORNER_LIMIT = 0.45;

/**
 * Split coefficient of the shelf's low-pass (see codegen): k = 1 - b = 2K / (1 + K), K = tan(pi * f / fs).
 * This is the bilinear-transform one-pole low-pass with its pole at the Corner, whose response is exactly 1 at
 * 0 Hz and exactly 0 at half the sample rate. It lies in (0, 2): above 1 when the Corner is above fs / 4.
 */
export function shelfK(hz: number, fs: number): number {
  const f = Math.min(Math.max(hz, SHELF_FREQ_MIN), SHELF_CORNER_LIMIT * fs);
  const K = Math.tan((Math.PI * f) / fs);
  return (2 * K) / (1 + K);
}

/**
 * Shelf EQ, first order: a low-pass splits the sound into lows (lp) and highs (hp = x - lp); one part is turned
 * up or down by G and added back:  low shelf  y = x + (G - 1) * lp  (G at 0 Hz, 1 at fs/2)
 *                                  high shelf y = x + (G - 1) * hp  (1 at 0 Hz, G at fs/2)
 * so the shelf reaches exactly the set gain at one end and exactly 0 dB at the other.
 *
 * The low-pass is the bilinear one-pole lp[n] = b lp[n-1] + (1 - b) (x[n] + x[n-1]) / 2 with
 * k = 1 - b = shelfK(f). It is written as a one-pole on the mean m of this and the last input, which keeps
 * its gain at 0 Hz exactly 1 whatever k rounds to, while the zero at fs/2 comes from the mean:
 *   MULTRI in, 0.5; ADDS ACC32, h          m = x/2 + (last x)/2   (IS p.21, p.14; h holds last x/2)
 *   k < 0.99:  SUBS ACC32, s; MULTRI ACC32, k; ADDS ACC32, s           s + k (m - s)      (IS p.15, p.21, p.14)
 *   k >= 0.99: CPY_CC t, ACC32; SUBS ACC32, s; MULTRI ACC32, k - 1; ADDS ACC32, t
 *                                                       the same, as m + (k - 1)(m - s), since S.15 stops below 1
 *   CPY_CC s, ACC32; MULTRI in, 0.5; CPY_CC h, ACC32     (IS p.23)
 * Cut (G <= 1, constant or bound; a bound dB param arrives as a ratio below 1, see fx.ts):
 *   low:  SUBS in, s (hp); CPY_CC t, ACC32; MULTRI s, G (or MULTRR s, G); ADDS ACC32, t  -> hp + G * lp
 *   high: SUBS in, s (hp); MULTRI ACC32, G (or MULTRR ACC32, G); ADDS ACC32, s           -> G * hp + lp
 * Boost (constant G > 1, up to +12 dB, so (G - 1) / 4 < 0.75 fits S.15): everything at a quarter of full scale,
 * then SLS ACC32, 2 (IS p.16), which saturates, so a loud boost clips cleanly instead of wrapping:
 *   band = s (low) or SUBS in, s (high); MULTRI band, (G - 1) / 4; CPY_CC t, ACC32; MULTRI in, 0.25;
 *   ADDS ACC32, t; SLS ACC32, 2
 * Then CPY_CC out, ACC32. Exactly 0 dB is a plain copy.
 *
 * Settings on a control (BINDABILITY.md):
 * - Corner (register n = f / 10000): k = n * P(n), a cubic fitted at build time for this sample rate
 *   (emitScaledPoly: MULTRI, ADDSI, MULTRR x3, SLS; IS p.21, p.15, p.20, p.16), within 0.6% of shelfK at 24 kHz
 *   and 0.1% at 48 kHz in frequency. ADDSI ACC32, -1.0; CPY_CC km1 (IS p.15, p.23), and the split always uses
 *   the second form with MULTRR ACC32, km1 (IS p.20). +11 instructions, +1 register.
 * - Mode (low/high; a pot picks by halves, a switch: off = low, on = high): SUBS in, s; CPY_CC hp; the pick of
 *   emitZones/emitPick between s and hp; CPY_CC band (IS p.15, p.23, p.31, p.30). The gain then works on band
 *   for both shelves: cut y = (x - band) + G * band, boost as above. +14 instructions, +3 registers.
 * - Boost / Cut (dB level m = dB / 15): the boost form above covers cuts too, with (G - 1) / 4 made once per
 *   sample: MULTRI m, 15 / 6.02 / 32; ADDSI ACC32, -2/32 - guard; EXP2 ACC32 (G / 4, EXP2 needs a negative
 *   input); ADDSI ACC32, -0.25; CPY_CC gq (IS p.21, p.15, p.23), then MULTRR band, gq in place of the MULTRI.
 *   -15 .. +12 dB, within -0.006 dB (EXP2_GUARD; LOG2/EXP2 rounding UNVERIFIED). +5 instructions, +1 register.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const modeIdx = choiceIndex(ctx, 'mode', ['low', 'high']);
  const mode = modeIdx === undefined ? 'from control' : modeIdx === 1 ? 'high' : 'low';
  const freqOp = ctx.param('freq');
  const freq = isImm(freqOp) ? Math.min(SHELF_FREQ_MAX, Math.max(SHELF_FREQ_MIN, freqOp.imm)) : undefined;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const gain = ctx.param('gain');
  const emit = emitter(ctx);

  if (isImm(gain) && gain.imm === 1) {
    ctx.comment('Shelf EQ at 0 dB: the sound passes unchanged');
    emit('cpy_cc', out, input);
    return;
  }
  const s = ctx.alloc('lp', { cls: 'coreReg', lifetime: 'persistent' });
  const h = ctx.alloc('half', { cls: 'coreReg', lifetime: 'persistent' });
  let t: Operand | undefined;
  const temp = (): Operand => (t ??= ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' }));
  let masks: Operand[] = [];
  if (modeIdx === undefined) {
    ctx.comment('Shelf mode from control: low (first half) or high (second half)');
    masks = emitZones(ctx, emit, ctx.param('mode'), 2);
  }
  let gq: Operand | undefined;
  if (!isImm(gain)) {
    ctx.comment('Boost / Cut from control: (G - 1) / 4 with EXP2');
    emit('multri', gain, { imm: s15(-SHELF_GAIN_MIN / DB_PER_DOUBLING / 32) });
    emit('addsi', ACC, { imm: -2 / 32 - EXP2_GUARD });
    emit('exp2', ACC);
    emit('addsi', ACC, { imm: -0.25 });
    gq = ctx.alloc('gq', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', gq, ACC);
  }
  let km1: Operand | undefined;
  if (freq === undefined) {
    ctx.comment('Corner from control: k = 2K / (1 + K) from a fitted cubic, then k - 1');
    emitScaledPoly(emit, freqOp, shelfPoly(fs));
    emit('addsi', ACC, { imm: -1 });
    km1 = ctx.alloc('km1', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', km1, ACC);
  }
  const k = freq === undefined ? 1 : shelfK(freq, fs);
  ctx.comment(
    `Shelf EQ (${mode} shelf at ${freq === undefined ? 'a controlled corner' : `${freq} Hz`}): split with a low-pass that is 0 at the top`,
  );
  emit('multri', input, { imm: 0.5 });
  emit('adds', ACC, h);
  if (k < 0.99) {
    emit('subs', ACC, s);
    emit('multri', ACC, { imm: s15(k) });
    emit('adds', ACC, s);
  } else {
    emit('cpy_cc', temp(), ACC);
    emit('subs', ACC, s);
    if (km1) emit('multrr', ACC, km1);
    else emit('multri', ACC, { imm: s15(k - 1) });
    emit('adds', ACC, temp());
  }
  emit('cpy_cc', s, ACC);
  emit('multri', input, { imm: 0.5 });
  emit('cpy_cc', h, ACC);

  if (modeIdx === undefined) {
    // band = lows (s) or highs (x - s); then both shelves are y = x + (G - 1) * band.
    const hp = ctx.alloc('hp', { cls: 'coreReg', lifetime: 'sample' });
    const band = ctx.alloc('band', { cls: 'coreReg', lifetime: 'sample' });
    emit('subs', input, s);
    emit('cpy_cc', hp, ACC);
    emitPick(emit, masks[0]!, s, hp);
    emit('cpy_cc', band, ACC);
    if (isImm(gain) && gain.imm < 1) {
      emit('subs', input, band);
      emit('cpy_cc', temp(), ACC);
      emit('multri', band, { imm: s15(gain.imm) });
      emit('adds', ACC, temp());
    } else {
      if (gq) emit('multrr', band, gq);
      else emit('multri', band, { imm: s15(((gain as { imm: number }).imm - 1) / 4) });
      emit('cpy_cc', temp(), ACC);
      emit('multri', input, { imm: 0.25 });
      emit('adds', ACC, temp());
      emit('sls', ACC, { imm: 2 });
    }
    emit('cpy_cc', out, ACC);
    return;
  }

  if (isImm(gain) && gain.imm < 1) {
    if (mode === 'high') {
      emit('subs', input, s);
      emit('multri', ACC, { imm: s15(gain.imm) });
      emit('adds', ACC, s);
    } else {
      emit('subs', input, s);
      emit('cpy_cc', temp(), ACC);
      emit('multri', s, { imm: s15(gain.imm) });
      emit('adds', ACC, temp());
    }
  } else {
    const op = gq ? 'multrr' : 'multri';
    const q = gq ?? { imm: s15(((gain as { imm: number }).imm - 1) / 4) };
    if (mode === 'high') {
      emit('subs', input, s);
      emit(op, ACC, q);
    } else {
      emit(op, s, q);
    }
    emit('cpy_cc', temp(), ACC);
    emit('multri', input, { imm: 0.25 });
    emit('adds', ACC, temp());
    emit('sls', ACC, { imm: 2 });
  }
  emit('cpy_cc', out, ACC);
}

/** The Corner's runtime mapping at `fs`: k(n) for n = f / SHELF_FREQ_MAX (BINDABILITY.md, approach (b)). */
export function shelfPoly(fs: number): ScaledPoly {
  return planScaledPoly((n) => shelfK(n * SHELF_FREQ_MAX, fs), SHELF_FREQ_MIN / SHELF_FREQ_MAX, 1);
}
