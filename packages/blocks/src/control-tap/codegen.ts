// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitScale, emitter, msToSamples } from '../shared/fx.ts';

const SFR_TAPTEMPO = { phys: 'TAPTEMPO' }; // SFR 45: samples between the last two taps (IS p.41, p.48)

/**
 * out = min(1, TAPTEMPO / rangeSamples), so 1.0 means "a tap period as long as Range".
 *   CPY_CS ACC32, TAPTEMPO   (IS p.23)
 *   SLS ACC32, 16            (IS p.16)  t * 2^16, saturating if t >= 32768
 *   MULTRI ACC32, c / 2^n; SLS ACC32, n  (emitScale; IS p.21, p.16) with c = 32768 / rangeSamples,
 *                            so ACC32 = t * 2^31 / rangeSamples, saturating at 1.0
 *   CPY_CC out, ACC32        (IS p.23)
 * Before the first two taps TAPTEMPO holds whatever the chip starts with (not stated in IS v1.2).
 */
export function codegen(ctx: CodegenContext): void {
  const rangeMs = Number(ctx.paramValue('range') ?? 600);
  const d = msToSamples(rangeMs, ctx.sampleRate);
  const out = ctx.output('out');
  ctx.comment(`Tap tempo: period / ${d} samples`);
  ctx.emit('cpy_cs', ACC, SFR_TAPTEMPO);
  ctx.emit('sls', ACC, { imm: 16 });
  emitScale(emitter(ctx), ACC, 32768 / d);
  ctx.emit('cpy_cc', out, ACC);
}
