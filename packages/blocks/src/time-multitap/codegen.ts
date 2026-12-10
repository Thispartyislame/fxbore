// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, DELAY_WORDS_MAX, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { boundAsLength, emitChoose, emitZones } from '../shared/bound.ts';
import { emitReadControlled, emitReadFixed, emitWriteTowardZero } from '../shared/delayline.ts';

boundAsLength('time.multitap', 'time'); // Time on a control: emitRateShape, nearest scale (bound.ts)

export const MULTITAP_TIME_MIN = 20;
export const MULTITAP_TIME_MAX = 300;

/** Delay of tap i (1..n) in samples for a longest delay of D samples: evenly spaced, round(i * D / n). */
export function tapDelay(i: number, n: number, d: number): number {
  return Math.round((i * d) / n);
}

/**
 * Level of the first echo (ADR-030). The echoes of a held note add up: at full level the defaults (3 echoes, Fade
 * 70%, Repeats 20%) came out up to +8.75 dB louder than the input and clipped an ordinary plucked note. At half level
 * the same pattern peaks below the input's level on a plucked note.
 */
export const ECHO_LEVEL = 0.5;

/** Level of tap i (1..n): ECHO_LEVEL * fade^(i - 1), so each tap is quieter than the one before by the Fade amount. */
export function tapLevel(i: number, fade: number): number {
  return ECHO_LEVEL * Math.pow(fade, i - 1);
}

/**
 * Multi-tap echo: one delay line read at n evenly spaced points (taps), the longest at Time. The taps are added
 * up, tap i at level ECHO_LEVEL * fade^(i-1); the longest tap (at full level) is also fed back into the line.
 *   longest tap: read (emitReadFixed / emitReadControlled: WRDLD or MULTRI, then INTERP; IS p.28, p.21, p.38);
 *                CPY_CC last, ACC32; MULTRI ACC32, level; CPY_CC sum, ACC32         (IS p.23, p.21)
 *   tap i < n:   read; MULTRI ACC32, level; ADDS ACC32, sum; CPY_CC sum (or out)    (IS p.14, saturating)
 *   write:       MULTRI last, fb (or MULTRR last, fbReg); ADDS ACC32, in; WRDEL line, ACC32  (IS p.21/20, p.27)
 *                or WRDEL line, in with no feedback.
 * A controlled Time reads every tap at its share of Time * 300 ms, so the taps stay evenly spaced. The line
 * holds D + 2 words (INTERP reads one past the offset); a controlled Time reserves the full 300 ms.
 *
 * Fade on a control (register f = fade / 100): the levels f^j / 2 are made once per sample, MULTRI f, 0.5;
 * CPY_CC f1, ACC32; MULTRR f1, f; CPY_CC f2, ACC32 (and f^3 / 2 the same way) (IS p.21, p.20, p.23), and each
 * MULTRI ACC32, level becomes MULTRR ACC32, f^j / 2 (MULTRI ACC32, 0.5 for the first tap).
 * Exact up to rounding; +2 instructions and 1 core register per power.
 * Echoes on a control (a pot in three zones, a switch between two of the counts): emitZones (2 boundaries) picks
 * 2, 3 or 4. The longest tap (Time) is read once into `last`; each count's sum is built in its own register from
 * `last` and its own shorter taps (1 + 2 + 3 reads), and emitChoose picks one (bit-exact, see bound.ts).
 * The feedback still comes from the longest tap, which every count shares.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const time = ctx.param('time');
  const fb = ctx.param('feedback');
  const tapsValue = ctx.paramValue('taps');
  const tapsBound = tapsValue === undefined;
  const n = tapsBound ? 4 : Math.min(4, Math.max(2, Number(tapsValue ?? '3')));
  const fadeOp = ctx.param('fade');
  const fadeValue = ctx.paramValue('fade');
  const fadeBound = fadeValue === undefined && !isImm(fadeOp);
  const fade = Math.min(100, Math.max(10, Number(fadeValue ?? 70))) / 100;
  const maxWords = DELAY_WORDS_MAX - 2;
  const dMax = Math.min(maxWords, msToSamples(MULTITAP_TIME_MAX, fs));
  const d = isImm(time) ? Math.min(dMax, msToSamples(time.imm, fs)) : dMax;
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const last = ctx.alloc('last', { cls: 'coreReg', lifetime: 'sample' });
  const sum = ctx.alloc('sum', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);

  const read = (i: number, of = n) => {
    if (isImm(time)) emitReadFixed(emit, line, tapDelay(i, of, d));
    else emitReadControlled(emit, line, time, (i * dMax) / of);
  };
  /** Powers of a controlled Fade: pow[j] = f^j (pow[1] is the control itself). */
  const pow: Operand[] = [];
  const scale = (i: number) => {
    if (fadeBound) {
      if (i > 1) emit('multrr', ACC, pow[i - 1]!);
      else emit('multri', ACC, { imm: ECHO_LEVEL });
      return;
    }
    emit('multri', ACC, { imm: s15(tapLevel(i, fade)) });
  };

  const taps = tapsBound ? '2, 3 or 4 (from control)' : `${n}`;
  ctx.comment(
    isImm(time)
      ? `Multi-tap echo: ${taps} taps, longest ${d} samples`
      : `Multi-tap echo: ${taps} taps, controlled time up to ${dMax} samples`,
  );
  if (fadeBound) {
    pow[1] = ctx.alloc('f1', { cls: 'coreReg', lifetime: 'sample' });
    emit('multri', fadeOp, { imm: ECHO_LEVEL });
    emit('cpy_cc', pow[1], ACC);
    for (let j = 2; j < n; j++) {
      pow[j] = ctx.alloc(`f${j}`, { cls: 'coreReg', lifetime: 'sample' });
      emit('multrr', pow[j - 1]!, fadeOp);
      emit('cpy_cc', pow[j]!, ACC);
    }
  }
  if (tapsBound) {
    const masks = emitZones(ctx, emit, ctx.param('taps'), 3);
    read(n);
    emit('cpy_cc', last, ACC);
    const sums = [2, 3, 4].map((k) => {
      const s = k === 2 ? sum : ctx.alloc(`sum${k}`, { cls: 'coreReg', lifetime: 'sample' });
      if (fadeBound || tapLevel(k, fade) < 1) {
        if (fadeBound) emit('multrr', last, pow[k - 1]!);
        else emit('multri', last, { imm: s15(tapLevel(k, fade)) });
        emit('cpy_cc', s, ACC);
      } else emit('cpy_cc', s, last);
      for (let i = 1; i < k; i++) {
        read(i, k);
        scale(i);
        emit('adds', ACC, s);
        emit('cpy_cc', s, ACC);
      }
      return s;
    });
    emitChoose(ctx, emit, masks, sums, [true, true, true]);
    emit('cpy_cc', out, ACC);
  } else {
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
  }
  if (isImm(fb) && fb.imm === 0) {
    emit('wrdel', line, input);
    return;
  }
  if (isImm(fb)) emit('multri', last, { imm: s15(fb.imm / 100) });
  else emit('multrr', last, fb);
  emit('adds', ACC, input);
  emitWriteTowardZero(emit, last);
  emit('wrdel', line, ACC);
}
