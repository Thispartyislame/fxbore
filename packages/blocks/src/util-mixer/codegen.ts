// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15, type Emit } from '../shared/fx.ts';

/**
 * out = dry + mix * (wet - dry), mix in 0..1 (a crossfade, so the level stays even).
 *   SUBS wet, dry                     (IS p.15, saturating)
 *   MULTRI ACC32, mix or MULTRR ACC32, mixReg  (IS p.21 / p.20)
 *   ADDS ACC32, dry                   (IS p.14, saturating)
 *   CPY_CC out, ACC32                 (IS p.23)
 * `wet` may be ACC32 itself.
 */
export function emitMix(emit: Emit, dry: Operand, wet: Operand, mix: Operand, out: Operand): void {
  emit('subs', wet, dry);
  if (isImm(mix)) emit('multri', ACC, mix);
  else emit('multrr', ACC, mix);
  emit('adds', ACC, dry);
  emit('cpy_cc', out, ACC);
}

/** Constant 0% and 100% are plain copies (CPY_CC, IS p.23), since S.15 can't hold 1.0. */
export function codegen(ctx: CodegenContext): void {
  const dry = ctx.input('dry');
  const wet = ctx.input('wet');
  const out = ctx.output('out');
  const mix = ctx.param('mix');
  ctx.comment('Mixer: out = dry + mix * (wet - dry)');
  if (isImm(mix) && mix.imm <= 0) {
    ctx.emit('cpy_cc', out, dry);
    return;
  }
  if (isImm(mix) && mix.imm >= 100) {
    ctx.emit('cpy_cc', out, wet);
    return;
  }
  emitMix(emitter(ctx), dry, wet, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
}
