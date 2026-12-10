// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import { onePoleG } from '../filter-onepole/codegen.ts';
import { emitScaledPoly, planScaledPoly, type ScaledPoly } from '../shared/bound.ts';

export const TILT_FREQ_MIN = 100;
export const TILT_FREQ_MAX = 4000;

/**
 * Smallest S.15 step, subtracted from every EXP2 input. EXP2 needs a negative S5.26 input (IS p.21: "S must be
 * 1"), and tilt +-100% would otherwise ask for exactly 2^0. In S5.26 units the step is 2^-15 * 32 = 2^-10, so
 * both gains come out 2^(-2^-10) = 0.99932 times too small (-0.006 dB).
 */
export const EXP2_GUARD = 1 / 32768;

/**
 * The Pivot's runtime mapping at `fs`: the bilinear one-pole step G(n * 4000 * 2^t) for n = f / 4000
 * (BINDABILITY.md (b)). A constant tilt t goes into the fit, so the step is the exact corner's; with the tilt on a
 * control the fit is for t = 0 and the step is scaled by 2^t at runtime.
 */
export function tiltPoly(fs: number, t = 0): ScaledPoly {
  return planScaledPoly(
    (n) => onePoleG(tiltCorner(n * TILT_FREQ_MAX, t), fs),
    TILT_FREQ_MIN / TILT_FREQ_MAX,
    1,
  );
}

/** Gains at tilt t (-1..1): lows 2^-t, highs 2^t, i.e. -6.02 to +6.02 dB at the ends. */
export function tiltGains(t: number): { low: number; high: number } {
  return { low: Math.pow(2, -t), high: Math.pow(2, t) };
}

/**
 * Corner of the split for tilt t and a Pivot of `pivot` Hz: pivot * 2^t (ADR-030). With lows x 2^-t and highs
 * x 2^t, the response (2^-t + 2^t s/wc) / (1 + s/wc) is 0 dB exactly at wc / 2^t and mirror-symmetric (in log
 * pitch) around it, so the Pivot is where the see-saw balances. A split at the Pivot itself measured +3 dB there.
 */
export function tiltCorner(pivot: number, t: number): number {
  return pivot * Math.pow(2, t);
}

/**
 * Tilt EQ: one control turns the highs up and the lows down by the same number of dB (or the other way round),
 * balancing on the Pivot. A bilinear one-pole low-pass (as filter.onepole: SUBS, MULTRI, CPY_CC, ADDS, CPY_CC,
 * ADDS, CPY_CC; IS p.15, p.21, p.23, p.14) at tiltCorner splits the sound into lp and hp = x - lp, and
 *   y = 2^-t * lp + 2^t * hp,   t = Tilt / 100 in -1..1.
 * Everything is computed at half scale (both gains / 2 are at most 1.0) and doubled at the end with
 * SLS ACC32, 1 (IS p.16, saturating).
 * Constant tilt: the gains / 2 are S.15 immediates: SUBS in, lp; MULTRI ACC32, 2^t / 2; CPY_CC h, ACC32;
 *   MULTRI lp, 2^-t / 2; ADDS ACC32, h; SLS ACC32, 1.
 * Controlled tilt (register t): the gains come from EXP2 (IS p.21), whose input is S5.26, i.e. a register
 *   holding the fraction v means 32 * v:
 *   MULTRI t, 1/32 ; ADDSI ACC32, -(1/32 + guard) ; EXP2 ACC32 ; CPY_CC a, ACC32      a = 2^(t - 1)  = 2^t / 2
 *   (split, with the step G(pivot) * 2^t = 2 a G(pivot): MULTRI a, 2 G or MULTRR g0, a; SLS ACC32, 1; CPY_CC k)
 *   MULTRI t, -1/32; ADDSI ACC32, -(1/32 + guard) ; EXP2 ACC32 ; MULTRR ACC32, lp ; CPY_CC b, ACC32
 *   SUBS in, lp ; MULTRR ACC32, a ; ADDS ACC32, b ; SLS ACC32, 1
 * Then CPY_CC out, ACC32. The guard keeps every EXP2 input negative (see EXP2_GUARD).
 * Both constant: the step is the exact G(tiltCorner); a constant tilt with the Pivot on a control fits
 * G(tiltCorner) directly (below). With the tilt on a control, the step is G(pivot) * 2^t, which is G of the
 * corner while the corner is well below half the sample rate (within 2% of the corner up to 2 kHz at 48 kHz,
 * 15% at the top of the range: a 4 kHz Pivot tilted fully bright).
 * Pivot on a control (register n = f / 4000): G = n * P(n), a cubic fitted at build time (emitScaledPoly:
 * MULTRI, ADDSI, MULTRR x3, maybe SLS; IS p.21, p.15, p.20, p.16), then CPY_CC g0.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const freqOp = ctx.param('freq');
  const freq = isImm(freqOp) ? Math.min(TILT_FREQ_MAX, Math.max(TILT_FREQ_MIN, freqOp.imm)) : undefined;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const tilt = ctx.param('tilt');
  const emit = emitter(ctx);
  const tc = isImm(tilt) ? Math.min(1, Math.max(-1, tilt.imm / 100)) : undefined;
  const s = ctx.alloc('state', { cls: 'coreReg', lifetime: 'persistent' });
  const lp = ctx.alloc('lp', { cls: 'coreReg', lifetime: 'sample' });
  const v = ctx.alloc('v', { cls: 'coreReg', lifetime: 'sample' });

  let g0: Operand | undefined;
  if (freq === undefined) {
    ctx.comment('Tilt EQ: pivot from control, split step from a fitted curve');
    emitScaledPoly(emit, freqOp, tiltPoly(fs, tc ?? 0));
    g0 = ctx.alloc('g0', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', g0, ACC);
  } else ctx.comment(`Tilt EQ: pivot ${freq} Hz`);

  let a: Operand | undefined;
  if (tc === undefined) {
    a = ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' });
    ctx.comment('Tilt from control: highs x 2^t, lows x 2^-t (EXP2), at half scale');
    emit('multri', tilt, { imm: 1 / 32 });
    emit('addsi', ACC, { imm: s15(-(1 / 32 + EXP2_GUARD)) });
    emit('exp2', ACC);
    emit('cpy_cc', a, ACC);
  }

  let k: Operand;
  if (tc !== undefined && freq !== undefined) {
    k = { imm: s15(onePoleG(tiltCorner(freq, tc), fs)) };
  } else if (a === undefined) {
    k = g0!; // constant tilt, pivot on a control: the fit already gives the corner's step
  } else {
    k = ctx.alloc('k', { cls: 'coreReg', lifetime: 'sample' });
    if (g0 === undefined)
      emitScale(emit, a, 2 * onePoleG(freq!, fs)); // tilt on a control
    else {
      emit('multrr', g0, a);
      emit('sls', ACC, { imm: 1 });
    }
    emit('cpy_cc', k, ACC);
  }
  emit('subs', input, s);
  emit(isImm(k) ? 'multri' : 'multrr', ACC, k);
  emit('cpy_cc', v, ACC);
  emit('adds', ACC, s);
  emit('cpy_cc', lp, ACC);
  emit('adds', ACC, v);
  emit('cpy_cc', s, ACC);

  if (tc !== undefined) {
    const g = tiltGains(tc);
    const h = v; // v is free once the split is done
    emit('subs', input, lp);
    emit('multri', ACC, { imm: s15(g.high / 2) });
    emit('cpy_cc', h, ACC);
    emit('multri', lp, { imm: s15(g.low / 2) });
    emit('adds', ACC, h);
  } else {
    const b = v; // v is free once the split is done
    emit('multri', tilt, { imm: -1 / 32 });
    emit('addsi', ACC, { imm: s15(-(1 / 32 + EXP2_GUARD)) });
    emit('exp2', ACC);
    emit('multrr', ACC, lp);
    emit('cpy_cc', b, ACC);
    emit('subs', input, lp);
    emit('multrr', ACC, a!);
    emit('adds', ACC, b);
  }
  emit('sls', ACC, { imm: 1 });
  emit('cpy_cc', out, ACC);
}
