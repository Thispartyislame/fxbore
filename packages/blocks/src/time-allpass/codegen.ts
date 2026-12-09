// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { emitter, isImm, msToSamples } from '../shared/fx.ts';
import { emitAllpass, emitReadControlled, emitReadFixed } from '../shared/delayline.ts';
import { boundAsLength } from '../shared/bound.ts';

boundAsLength('time.allpass', 'time'); // Time on a control: emitRateShape, nearest scale (bound.ts)

export const ALLPASS_TIME_MIN = 1;
export const ALLPASS_TIME_MAX = 50;

/**
 * Time-domain all-pass (Schroeder): H(z) = (g + z^-D) / (1 + g z^-D). Every pitch comes out at the same level;
 * only the timing is smeared into a cloud of decaying echoes D apart. See emitAllpass (shared/delayline.ts) for
 * the instructions and why the IS pair APA/APB is not used yet (it needs the tail address `name#`, IS p.50).
 * The tail is read with WRDLD + INTERP (fixed time) or MULTRI + INTERP (controlled time); IS p.28, p.21, p.38.
 * The line holds D + 2 words; a controlled time reserves the full 50 ms.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const time = ctx.param('time');
  const amount = ctx.param('amount');
  const dMax = msToSamples(ALLPASS_TIME_MAX, fs);
  const d = isImm(time) ? Math.min(dMax, msToSamples(time.imm, fs)) : dMax;
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const t = ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);
  const g = isImm(amount) ? { imm: amount.imm / 100 } : amount;

  ctx.comment(isImm(time) ? `All-pass: ${d} samples` : `All-pass: controlled time, up to ${dMax} samples`);
  emitAllpass(
    emit,
    () => (isImm(time) ? emitReadFixed(emit, line, d) : emitReadControlled(emit, line, time, dMax)),
    line,
    input,
    g,
    t,
    out,
  );
}
