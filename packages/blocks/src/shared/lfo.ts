// Instructions cited to "FX Core Instruction Set" v1.2 (IS) and datasheet DS_V1.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, isImm, lfoCoefficient, presetOf, s15 } from './fx.ts';

export const RATE_MIN = 0.05;
export const RATE_MAX = 20; // LFOs are designed for 0-20 Hz (DS_V1 p.13-14)

export interface LfoHandle {
  /** LFO selector (reserved word LFOn, IS p.41). */
  sel: Operand;
  /** LFOn_S sine output, S.31 in -1..+1 (IS p.41, DS_V1 p.13). */
  sin: Operand;
  /** LFOn_C cosine output (IS p.41). */
  cos: Operand;
}

/**
 * Allocates a sine LFO and sets its rate.
 * - constant rate: header preset of LFOn_F (IS p.41: LFOn_F is settable by .SREG) with the DS_V1 p.13 value
 *   (2^31 - 1) * 2*pi*F / Fs, passed as the S.31 fraction 2*pi*F/Fs. Costs no instructions.
 * - controlled rate (normalized F / RATE_MAX): MULTRI rate, 2*pi*RATE_MAX/Fs (IS p.21) then
 *   CPY_SC LFOn_F, ACC32 (IS p.24; LFOn_F is R/W, IS p.41) every sample.
 */
export function setupLfo(ctx: CodegenContext, rate: Operand): LfoHandle {
  const lfo = ctx.alloc('lfo', { cls: 'sineLfo', lifetime: 'persistent' });
  const sym = 'sym' in lfo ? lfo.sym : 'lfo';
  const freq = { sym: `${sym}.F` };
  if (isImm(rate)) {
    const hz = Math.min(RATE_MAX, Math.max(RATE_MIN, rate.imm));
    const preset = presetOf(ctx);
    if (!preset) throw new Error('this codegen context cannot set header presets (needed for the LFO rate)');
    preset(freq, lfoCoefficient(hz, ctx.sampleRate), 'S.31');
  } else {
    ctx.comment('LFO rate from control');
    ctx.emit('multri', rate, { imm: s15(lfoCoefficient(RATE_MAX, ctx.sampleRate)) });
    ctx.emit('cpy_sc', freq, ACC);
  }
  return { sel: lfo, sin: { sym: `${sym}.S` }, cos: { sym: `${sym}.C` } };
}
