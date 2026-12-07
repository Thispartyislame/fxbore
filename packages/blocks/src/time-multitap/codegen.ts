// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, DELAY_WORDS_MAX, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { emitReadControlled, emitReadFixed } from '../shared/delayline.ts';

export const MULTITAP_TIME_MIN = 20;
export const MULTITAP_TIME_MAX = 300;

/** Delay of tap i (1..n) in samples for a longest delay of D samples: evenly spaced, round(i * D / n). */
export function tapDelay(i: number, n: number, d: number): number {
  return Math.round((i * d) / n);
}

/** Level of tap i (1..n): fade^(i - 1), so each tap is quieter than the one before by the Fade amount. */
export function tapLevel(i: number, fade: number): number {
  return Math.pow(fade, i - 1);
}

/**
 * Multi-tap echo: one delay line read at n evenly spaced points (taps), the longest at Time. The taps are added
 * up, tap i at level fade^(i-1); the longest tap is also fed back into the line.
 *   longest tap: read (emitReadFixed / emitReadControlled: WRDLD or MULTRI, then INTERP; IS p.28, p.21, p.38);
 *                CPY_CC last, ACC32; [MULTRI ACC32, level]; CPY_CC sum, ACC32       (IS p.23, p.21)
 *   tap i < n:   read; [MULTRI ACC32, level]; ADDS ACC32, sum; CPY_CC sum (or out)  (IS p.14, saturating)
 *   write:       MULTRI last, fb (or MULTRR last, fbReg); ADDS ACC32, in; WRDEL line, ACC32  (IS p.21/20, p.27)
 *                or WRDEL line, in with no feedback.
 * A controlled Time reads every tap at its share of Time * 300 ms, so the taps stay evenly spaced. The line
 * holds D + 2 words (INTERP reads one past the offset); a controlled Time reserves the full 300 ms.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const time = ctx.param('time');
  const fb = ctx.param('feedback');
  const n = Math.min(4, Math.max(2, Number(ctx.paramValue('taps') ?? '3')));
  const fade = Math.min(100, Math.max(10, Number(ctx.paramValue('fade') ?? 70))) / 100;
  const maxWords = DELAY_WORDS_MAX - 2;
  const dMax = Math.min(maxWords, msToSamples(MULTITAP_TIME_MAX, fs));
  const d = isImm(time) ? Math.min(dMax, msToSamples(time.imm, fs)) : dMax;
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const last = ctx.alloc('last', { cls: 'coreReg', lifetime: 'sample' });
  const sum = ctx.alloc('sum', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);

  const read = (i: number) => {
    if (isImm(time)) emitReadFixed(emit, line, tapDelay(i, n, d));
    else emitReadControlled(emit, line, time, (i * dMax) / n);
  };
  const scale = (i: number) => {
    const lv = tapLevel(i, fade);
    if (lv < 1) emit('multri', ACC, { imm: s15(lv) });
  };

  ctx.comment(
    isImm(time)
      ? `Multi-tap echo: ${n} taps, longest ${d} samples`
      : `Multi-tap echo: ${n} taps, controlled time up to ${dMax} samples`,
  );
  read(n);
  emit('cpy_cc', last, ACC);
  scale(n);
  emit('cpy_cc', sum, ACC);
  for (let i = 1; i < n; i++) {
    read(i);
    scale(i);
    emit('adds', ACC, sum);
    emit('cpy_cc', i === n - 1 ? out : sum, ACC);
  }
  if (isImm(fb) && fb.imm === 0) {
    emit('wrdel', line, input);
    return;
  }
  if (isImm(fb)) emit('multri', last, { imm: s15(fb.imm / 100) });
  else emit('multrr', last, fb);
  emit('adds', ACC, input);
  emit('wrdel', line, ACC);
}
