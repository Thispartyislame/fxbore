// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { onePoleK } from '../filter-onepole/codegen.ts';

export const TILT_FREQ_MIN = 100;
export const TILT_FREQ_MAX = 4000;

/**
 * Smallest S.15 step, subtracted from every EXP2 input. EXP2 needs a negative S5.26 input (IS p.21: "S must be
 * 1"), and tilt +-100% would otherwise ask for exactly 2^0. In S5.26 units the step is 2^-15 * 32 = 2^-10, so
 * both gains come out 2^(-2^-10) = 0.99932 times too small (-0.006 dB).
 */
export const EXP2_GUARD = 1 / 32768;

/** Gains at tilt t (-1..1): lows 2^-t, highs 2^t, i.e. -6.02 to +6.02 dB at the ends. */
export function tiltGains(t: number): { low: number; high: number } {
  return { low: Math.pow(2, -t), high: Math.pow(2, t) };
}

/**
 * Tilt EQ: one control turns the highs up and the lows down by the same number of dB (or the other way round),
 * pivoting around the Pivot pitch. A one-pole low-pass (as filter.onepole: SUBS, MULTRI, ADDS, CPY_CC; IS p.15,
 * p.21, p.14, p.23) splits the sound into lp and hp = x - lp, and
 *   y = 2^-t * lp + 2^t * hp,   t = Tilt / 100 in -1..1.
 * Everything is computed at half scale (both gains / 2 are at most 1.0) and doubled at the end with
 * SLS ACC32, 1 (IS p.16, saturating).
 * Constant tilt: the gains / 2 are S.15 immediates: SUBS in, lp; MULTRI ACC32, 2^t / 2; CPY_CC h, ACC32;
 *   MULTRI lp, 2^-t / 2; ADDS ACC32, h; SLS ACC32, 1.
 * Controlled tilt (register t): the gains come from EXP2 (IS p.21), whose input is S5.26, i.e. a register
 *   holding the fraction v means 32 * v:
 *   MULTRI t, 1/32 ; ADDSI ACC32, -(1/32 + guard) ; EXP2 ACC32 ; CPY_CC a, ACC32      a = 2^(t - 1)  = 2^t / 2
 *   MULTRI t, -1/32; ADDSI ACC32, -(1/32 + guard) ; EXP2 ACC32 ; MULTRR ACC32, lp ; CPY_CC b, ACC32
 *   SUBS in, lp ; MULTRR ACC32, a ; ADDS ACC32, b ; SLS ACC32, 1
 * Then CPY_CC out, ACC32. The guard keeps every EXP2 input negative (see EXP2_GUARD).
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const freq = Math.min(TILT_FREQ_MAX, Math.max(TILT_FREQ_MIN, Number(ctx.paramValue('freq') ?? 800)));
  const input = ctx.input('in');
  const out = ctx.output('out');
  const tilt = ctx.param('tilt');
  const emit = emitter(ctx);
  const lp = ctx.alloc('lp', { cls: 'coreReg', lifetime: 'persistent' });
  const k = s15(onePoleK(freq, fs));

  ctx.comment(`Tilt EQ: pivot ${freq} Hz`);
  emit('subs', input, lp);
  emit('multri', ACC, { imm: k });
  emit('adds', ACC, lp);
  emit('cpy_cc', lp, ACC);

  if (isImm(tilt)) {
    const t = Math.min(1, Math.max(-1, tilt.imm / 100));
    const g = tiltGains(t);
    const h = ctx.alloc('h', { cls: 'coreReg', lifetime: 'sample' });
    emit('subs', input, lp);
    emit('multri', ACC, { imm: s15(g.high / 2) });
    emit('cpy_cc', h, ACC);
    emit('multri', lp, { imm: s15(g.low / 2) });
    emit('adds', ACC, h);
  } else {
    const a = ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' });
    const b = ctx.alloc('b', { cls: 'coreReg', lifetime: 'sample' });
    const bias = { imm: s15(-(1 / 32 + EXP2_GUARD)) };
    ctx.comment('Tilt from control: highs x 2^t, lows x 2^-t (EXP2), at half scale');
    emit('multri', tilt, { imm: 1 / 32 });
    emit('addsi', ACC, bias);
    emit('exp2', ACC);
    emit('cpy_cc', a, ACC);
    emit('multri', tilt, { imm: -1 / 32 });
    emit('addsi', ACC, bias);
    emit('exp2', ACC);
    emit('multrr', ACC, lp);
    emit('cpy_cc', b, ACC);
    emit('subs', input, lp);
    emit('multrr', ACC, a);
    emit('adds', ACC, b);
  }
  emit('sls', ACC, { imm: 1 });
  emit('cpy_cc', out, ACC);
}
