// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { onePoleK } from '../filter-onepole/codegen.ts';

export const SHELF_FREQ_MIN = 30;
export const SHELF_FREQ_MAX = 10000;
export const SHELF_GAIN_MIN = -15;
export const SHELF_GAIN_MAX = 12;

/**
 * Shelf EQ: a one-pole low-pass splits the sound into lows (lp) and highs (hp = x - lp); one part is turned up
 * or down by G and added back:  low shelf  y = x + (G - 1) * lp
 *                                high shelf y = x + (G - 1) * hp
 * The one-pole (as filter.onepole): SUBS in, s; MULTRI ACC32, k; ADDS ACC32, s; CPY_CC s, ACC32
 * (IS p.15, p.21, p.14, p.23), k = 1 - e^(-2*pi*f/fs) (IS p.45 form).
 * Cut (G <= 1, constant or bound; a bound dB param arrives as a ratio below 1, see fx.ts):
 *   low:  SUBS in, s (hp); CPY_CC t, ACC32; MULTRI s, G (or MULTRR s, G); ADDS ACC32, t  -> hp + G * lp
 *   high: SUBS in, s (hp); MULTRI ACC32, G (or MULTRR ACC32, G); ADDS ACC32, s           -> G * hp + lp
 * Boost (constant G > 1, up to +12 dB, so (G - 1) / 4 < 0.75 fits S.15): everything at a quarter of full scale,
 * then SLS ACC32, 2 (IS p.16), which saturates, so a loud boost clips cleanly instead of wrapping:
 *   band = s (low) or SUBS in, s (high); MULTRI band, (G - 1) / 4; CPY_CC t, ACC32; MULTRI in, 0.25;
 *   ADDS ACC32, t; SLS ACC32, 2
 * Then CPY_CC out, ACC32. Exactly 0 dB is a plain copy.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const mode = String(ctx.paramValue('mode') ?? 'low');
  const freq = Math.min(SHELF_FREQ_MAX, Math.max(SHELF_FREQ_MIN, Number(ctx.paramValue('freq') ?? 250)));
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
  const temp = () => ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' });
  const k = s15(onePoleK(freq, fs));
  ctx.comment(`Shelf EQ (${mode} shelf at ${freq} Hz): split with a one-pole low-pass`);
  emit('subs', input, s);
  emit('multri', ACC, { imm: k });
  emit('adds', ACC, s);
  emit('cpy_cc', s, ACC);

  if (!isImm(gain) || gain.imm < 1) {
    if (mode === 'high') {
      emit('subs', input, s);
      emit(isImm(gain) ? 'multri' : 'multrr', ACC, isImm(gain) ? { imm: s15(gain.imm) } : gain);
      emit('adds', ACC, s);
    } else {
      const t = temp();
      emit('subs', input, s);
      emit('cpy_cc', t, ACC);
      emit(isImm(gain) ? 'multri' : 'multrr', s, isImm(gain) ? { imm: s15(gain.imm) } : gain);
      emit('adds', ACC, t);
    }
  } else {
    const q = s15((gain.imm - 1) / 4);
    if (mode === 'high') {
      emit('subs', input, s);
      emit('multri', ACC, { imm: q });
    } else {
      emit('multri', s, { imm: q });
    }
    const t = temp();
    emit('cpy_cc', t, ACC);
    emit('multri', input, { imm: 0.25 });
    emit('adds', ACC, t);
    emit('sls', ACC, { imm: 2 });
  }
  emit('cpy_cc', out, ACC);
}
