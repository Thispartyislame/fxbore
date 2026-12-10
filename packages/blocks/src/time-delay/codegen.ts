// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, DELAY_WORDS_MAX, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { emitReadControlled, emitWriteTowardZero } from '../shared/delayline.ts';
import { boundAsLength } from '../shared/bound.ts';

boundAsLength('time.delay', 'time'); // Time on a control: emitRateShape, nearest scale (bound.ts)

export const TIME_MAX_MS = 600;

/**
 * Echo with feedback.
 *   read:  WRDLD ACC32, D   (IS p.28: D into bits 31:16, zeros below) for a fixed time, or
 *          MULTRI t, Dmax/32768 (IS p.21) for a controlled time t in 0..1, which puts t * Dmax into bits 30:16
 *          and the fraction into 15:0 (emitReadControlled: written half an S.15 step up so it encodes exactly);
 *          INTERP ACC32, line (IS p.38): linear interpolation at line + ACC32[30:16] with fraction ACC32[15:0].
 *          Offsets from the head address read older samples (IS p.50: write low, read high).
 *   out:   CPY_CC out, ACC32 (IS p.23)
 *   write: MULTRI ACC32, fb or MULTRR ACC32, fbReg (IS p.21/p.20); ADDS ACC32, in (IS p.14, saturating);
 *          WRDEL line, ACC32 (IS p.27: WRDEL ADDRESS, CREG). With feedback 0: WRDEL line, in.
 * The line holds D + 2 words because INTERP also reads the sample after the offset.
 * A controlled time reserves the full 600 ms of memory.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const time = ctx.param('time');
  const fb = ctx.param('feedback');
  const maxWords = DELAY_WORDS_MAX - 2;
  const dMax = Math.min(maxWords, msToSamples(TIME_MAX_MS, fs));

  if (isImm(time)) {
    const d = Math.min(maxWords, msToSamples(time.imm, fs));
    const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
    ctx.comment(`Delay: ${d} samples`);
    ctx.emit('wrdld', ACC, { imm: d });
    ctx.emit('interp', ACC, line);
    writeBack(ctx, line, input, out, fb);
  } else {
    const line = ctx.alloc('line', { cls: 'delay', size: dMax + 2, lifetime: 'persistent' });
    ctx.comment(`Delay: controlled time, up to ${dMax} samples`);
    emitReadControlled(emitter(ctx), line, time, dMax);
    writeBack(ctx, line, input, out, fb);
  }
}

function writeBack(
  ctx: CodegenContext,
  line: ReturnType<CodegenContext['alloc']>,
  input: ReturnType<CodegenContext['input']>,
  out: ReturnType<CodegenContext['output']>,
  fb: ReturnType<CodegenContext['param']>,
): void {
  const emit = emitter(ctx);
  emit('cpy_cc', out, ACC);
  if (isImm(fb) && fb.imm === 0) {
    emit('wrdel', line, input);
    return;
  }
  if (isImm(fb)) emit('multri', ACC, { imm: s15(fb.imm / 100) });
  else emit('multrr', ACC, fb);
  emit('adds', ACC, input);
  emitWriteTowardZero(emit, ctx.alloc('wr', { cls: 'coreReg', lifetime: 'sample' }));
  emit('wrdel', line, ACC);
}
