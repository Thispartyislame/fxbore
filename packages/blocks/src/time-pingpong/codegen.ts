// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, DELAY_WORDS_MAX, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { emitDelayOffset, emitReadFixed, emitWriteTowardZero } from '../shared/delayline.ts';
import { emitMix } from '../util-mixer/codegen.ts';
import { boundAsLength } from '../shared/bound.ts';

boundAsLength('time.pingpong', 'time'); // Time on a control: emitRateShape, nearest scale (bound.ts)

export const PINGPONG_TIME_MIN = 20;
export const PINGPONG_TIME_MAX = 200;

/**
 * Ping-pong echo: two delay lines of D samples in a loop. The input goes into the left line; whatever comes out
 * of the left line goes straight into the right line; whatever comes out of the right line goes back into the
 * left line, scaled by the feedback. So echoes alternate: left at D, right at 2D (same level), left at 3D and
 * right at 4D (times fb), and so on.
 *   a = left line read, b = right line read:
 *     fixed time:       WRDLD ACC32, D; INTERP ACC32, lineL; CPY_CC a  (and the same for lineR, b)
 *                       (IS p.28, p.38, p.23)
 *     controlled time:  MULTRI t, Dmax / 32768 (emitDelayOffset); CPY_CC off; INTERP off, lineL; CPY_CC a; INTERP off, lineR;
 *                       CPY_CC b  (IS p.21, p.23, p.38)
 *   left write:  MULTRI b, fb (or MULTRR b, fbReg); ADDS ACC32, in; WRDEL lineL, ACC32  (IS p.21/20, p.14, p.27)
 *                (WRDEL lineL, in with no feedback)
 *   right write: WRDEL lineR, a  (IS p.27)
 *   outputs:     left = in + mix * (a - in), right = in + mix * (b - in), as util.mixer (SUBS, MULTRI/MULTRR,
 *                ADDS, CPY_CC); plain copies at 0% and 100%.
 * Each line holds D + 2 words (INTERP reads one past the offset); a controlled time reserves 200 ms per line.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const outL = ctx.output('l');
  const outR = ctx.output('r');
  const time = ctx.param('time');
  const fb = ctx.param('feedback');
  const mix = ctx.param('mix');
  const dMax = Math.min(DELAY_WORDS_MAX - 2, msToSamples(PINGPONG_TIME_MAX, fs));
  const d = isImm(time) ? Math.min(dMax, msToSamples(time.imm, fs)) : dMax;
  const lineL = ctx.alloc('lineL', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const lineR = ctx.alloc('lineR', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const a = ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' });
  const b = ctx.alloc('b', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);

  if (isImm(time)) {
    ctx.comment(`Ping-pong echo: ${d} samples per side`);
    emitReadFixed(emit, lineL, d);
    emit('cpy_cc', a, ACC);
    emitReadFixed(emit, lineR, d);
    emit('cpy_cc', b, ACC);
  } else {
    ctx.comment(`Ping-pong echo: controlled time, up to ${dMax} samples per side`);
    const off = ctx.alloc('off', { cls: 'coreReg', lifetime: 'sample' });
    emitDelayOffset(emit, time, dMax);
    emit('cpy_cc', off, ACC);
    emit('interp', off, lineL);
    emit('cpy_cc', a, ACC);
    emit('interp', off, lineR);
    emit('cpy_cc', b, ACC);
  }
  if (isImm(fb) && fb.imm === 0) {
    emit('wrdel', lineL, input);
  } else {
    if (isImm(fb)) emit('multri', b, { imm: s15(fb.imm / 100) });
    else emit('multrr', b, fb);
    emit('adds', ACC, input);
    emitWriteTowardZero(emit, ctx.alloc('wr', { cls: 'coreReg', lifetime: 'sample' }));
    emit('wrdel', lineL, ACC);
  }
  emit('wrdel', lineR, a);
  for (const [wet, out] of [
    [a, outL],
    [b, outR],
  ] as const) {
    if (isImm(mix) && mix.imm <= 0) emit('cpy_cc', out, input);
    else if (isImm(mix) && mix.imm >= 100) emit('cpy_cc', out, wet);
    else emitMix(emit, input, wet, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
  }
}
