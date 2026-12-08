// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitScale, emitter } from '../shared/fx.ts';
import { TAP_LONGEST_DEFAULT_MS, tapScale } from '../shared/tap.ts';

const SFR_TAPTEMPO = { phys: 'TAPTEMPO' }; // SFR 45: samples between the last two taps (IS p.41, p.48)

/**
 * out = min(1, TAPTEMPO / D), D = Longest time in samples, so 1.0 means "a tap period as long as Longest time":
 *   CPY_CS ACC32, TAPTEMPO   (IS p.23)
 *   SLS ACC32, s             (IS p.16)  T * 2^s, saturating; s = 16 up to D = 32768 samples (0.68 s at 48 kHz),
 *                                       else 31 - ceil(log2 D), so T * 2^s stays below full scale up to D
 *   MULTRI ACC32, c / 2^n; SLS ACC32, n  (emitScale; IS p.21, p.16) with c = 2^(31 - s) / D,
 *                            so ACC32 = T / D, saturating at 1.0
 *   CPY_CC out, ACC32        (IS p.23)
 * Taps further apart than MAXTEMPO samples start over (IS p.48). Lowering raises MAXTEMPO to twice the longest
 * Longest time in the program when that is more than the header's 32767 (shared/tap.ts emitMaxTempo).
 * Settings in ms or Hz undo this scale exactly (shared/tap.ts tapScale): a time follows the tap, a rate makes
 * one cycle per tap (ADR-023).
 * Before the first two taps TAPTEMPO holds the header's starting value, which the official assembler sets to 0
 * ("Communicating with the FXCore", SFR word 8).
 */
export function codegen(ctx: CodegenContext): void {
  const rangeMs = Number(ctx.paramValue('range') ?? TAP_LONGEST_DEFAULT_MS);
  const t = tapScale(rangeMs, ctx.sampleRate);
  const out = ctx.output('out');
  ctx.comment(`Tap tempo: period / ${t.dSamples} samples`);
  ctx.emit('cpy_cs', ACC, SFR_TAPTEMPO);
  ctx.emit('sls', ACC, { imm: t.shift });
  emitScale(emitter(ctx), ACC, t.factor);
  ctx.emit('cpy_cc', out, ACC);
}
