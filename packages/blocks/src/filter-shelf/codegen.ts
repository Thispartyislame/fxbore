// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';

export const SHELF_FREQ_MIN = 30;
export const SHELF_FREQ_MAX = 10000;
export const SHELF_GAIN_MIN = -15;
export const SHELF_GAIN_MAX = 12;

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
  const h = ctx.alloc('half', { cls: 'coreReg', lifetime: 'persistent' });
  let t: Operand | undefined;
  const temp = (): Operand => (t ??= ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' }));
  const k = shelfK(freq, fs);
  ctx.comment(`Shelf EQ (${mode} shelf at ${freq} Hz): split with a low-pass that is 0 at the top`);
  emit('multri', input, { imm: 0.5 });
  emit('adds', ACC, h);
  if (k < 0.99) {
    emit('subs', ACC, s);
    emit('multri', ACC, { imm: s15(k) });
    emit('adds', ACC, s);
  } else {
    emit('cpy_cc', temp(), ACC);
    emit('subs', ACC, s);
    emit('multri', ACC, { imm: s15(k - 1) });
    emit('adds', ACC, temp());
  }
  emit('cpy_cc', s, ACC);
  emit('multri', input, { imm: 0.5 });
  emit('cpy_cc', h, ACC);

  if (!isImm(gain) || gain.imm < 1) {
    if (mode === 'high') {
      emit('subs', input, s);
      emit(isImm(gain) ? 'multri' : 'multrr', ACC, isImm(gain) ? { imm: s15(gain.imm) } : gain);
      emit('adds', ACC, s);
    } else {
      emit('subs', input, s);
      emit('cpy_cc', temp(), ACC);
      emit(isImm(gain) ? 'multri' : 'multrr', s, isImm(gain) ? { imm: s15(gain.imm) } : gain);
      emit('adds', ACC, temp());
    }
  } else {
    const q = s15((gain.imm - 1) / 4);
    if (mode === 'high') {
      emit('subs', input, s);
      emit('multri', ACC, { imm: q });
    } else {
      emit('multri', s, { imm: q });
    }
    emit('cpy_cc', temp(), ACC);
    emit('multri', input, { imm: 0.25 });
    emit('adds', ACC, temp());
    emit('sls', ACC, { imm: 2 });
  }
  emit('cpy_cc', out, ACC);
}
