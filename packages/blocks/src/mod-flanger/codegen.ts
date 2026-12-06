// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';
import { emitMix } from '../util-mixer/codegen.ts';

export const FL_DEPTH_MIN_MS = 0.5;
export const FL_DEPTH_MAX_MS = 8;
export const FL_FEEDBACK_MAX = 95;

/**
 * Flanger: a very short delay swept by an LFO, mixed with the dry sound, with feedback.
 *   MULTRI last, fb  or MULTRR last, fbReg  (IS p.21 / p.20)  feedback from last sample's delayed copy
 *   ADDS ACC32, in                          (IS p.14, saturating)
 *   WRDEL line, ACC32                       (IS p.27) write input + feedback at the head of the line
 *   WRDLD R15, D                            (IS p.28) depth in R15[30:16], R15[31] = 0 (IS p.37)
 *   CHR LFOn, line                          (IS p.37) ACC32 = line read at 0..D samples, following the LFO
 *   CPY_CC last, ACC32                      (IS p.23) keep the copy for next sample's feedback
 *   then the dry/wet mix of util.mixer (SUBS, MULTRI/MULTRR, ADDS, CPY_CC).
 * Feedback uses the copy from the previous sample, so the feedback path is one sample longer than the swept
 * delay. This keeps the line written before CHR reads it, so offset 0 reads this sample's input.
 * With feedback 0 the first three instructions become WRDEL line, in.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const fb = ctx.param('feedback');
  const mix = ctx.param('mix');
  const depthMs = Number(ctx.paramValue('depth') ?? 3);
  const d = Math.max(1, Math.min(msToSamples(FL_DEPTH_MAX_MS, fs), msToSamples(depthMs, fs)));
  const lfo = setupLfo(ctx, ctx.param('rate'));
  const line = ctx.alloc('line', { cls: 'delay', size: d + 2, lifetime: 'persistent' });
  const emit = emitter(ctx);

  ctx.comment(`Flanger: delay swings between 0 and ${d} samples`);
  if (isImm(fb) && fb.imm === 0) {
    emit('wrdel', line, input);
  } else {
    const last = ctx.alloc('last', { cls: 'coreReg', lifetime: 'persistent' });
    if (isImm(fb)) emit('multri', last, { imm: s15(fb.imm / 100) });
    else emit('multrr', last, fb);
    emit('adds', ACC, input);
    emit('wrdel', line, ACC);
    emit('wrdld', { phys: 'R15' }, { imm: d });
    emit('chr', lfo.sel, line);
    emit('cpy_cc', last, ACC);
    mixOut();
    return;
  }
  emit('wrdld', { phys: 'R15' }, { imm: d });
  emit('chr', lfo.sel, line);
  mixOut();

  function mixOut(): void {
    if (isImm(mix) && mix.imm >= 100) {
      emit('cpy_cc', out, ACC);
      return;
    }
    if (isImm(mix) && mix.imm <= 0) {
      emit('cpy_cc', out, input);
      return;
    }
    emitMix(emit, input, ACC, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
  }
}
