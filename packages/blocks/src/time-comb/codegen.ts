// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { emitReadControlled, emitReadFixed, emitWriteTowardZero } from '../shared/delayline.ts';
import { boundAsLength } from '../shared/bound.ts';

boundAsLength('time.comb', 'time'); // Time on a control: emitRateShape, nearest scale (bound.ts)

export const COMB_TIME_MIN = 1;
export const COMB_TIME_MAX = 25;

/**
 * Feedback comb filter: y[n] = x[n] + g * y[n - D]. Its echoes are so close together (1 to 25 ms) that the ear
 * hears a pitch at fs / D instead of separate echoes: H(z) = 1 / (1 - g z^-D), with peaks of 1 / (1 - g) at
 * multiples of fs / D (g > 0) or at odd multiples of fs / (2D) (g < 0).
 *   read y[n - D]:   WRDLD ACC32, D; INTERP ACC32, line (IS p.28, p.38), or MULTRI t, Dmax/32768; INTERP
 *                    (IS p.21; emitReadControlled, exact scale) for a controlled time
 *   MULTRI ACC32, g (or MULTRR ACC32, gReg)   (IS p.21 / p.20)
 *   ADDS ACC32, in                             (IS p.14, saturating)
 *   WRDEL line, ACC32                          (IS p.27) y[n], kept to its 16 MSBs (S.15 memory, IS p.50)
 *   CPY_CC out, ACC32                          (IS p.23)
 * The line holds D + 2 words; a controlled time reserves the full 25 ms.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const time = ctx.param('time');
  const fb = ctx.param('feedback');
  const dMax = msToSamples(COMB_TIME_MAX, fs);
  const d = isImm(time) ? Math.min(dMax, msToSamples(time.imm, fs)) : dMax;
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const emit = emitter(ctx);

  ctx.comment(
    isImm(time) ? `Comb filter: ${d} samples` : `Comb filter: controlled time, up to ${dMax} samples`,
  );
  if (isImm(time)) emitReadFixed(emit, line, d);
  else emitReadControlled(emit, line, time, dMax);
  if (isImm(fb)) emit('multri', ACC, { imm: s15(fb.imm / 100) });
  else emit('multrr', ACC, fb);
  emit('adds', ACC, input);
  emitWriteTowardZero(emit, ctx.alloc('wr', { cls: 'coreReg', lifetime: 'sample' }));
  emit('wrdel', line, ACC);
  emit('cpy_cc', out, ACC);
}
