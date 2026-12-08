// Instructions cited to "FX Core Instruction Set" v1.2 (IS) and datasheet DS_V1.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, isImm, lfoCoefficient, s15 } from './fx.ts';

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
 * The shift k of a controlled rate whose top is `maxHz` at `fs`: the largest k with LFOn_F(maxHz) * 2^k < 0.98,
 * so the S.15 immediate c * 2^k of MULTRI keeps 15 significant bits (10 at 48 kHz for 5 Hz, 8 for 20 Hz).
 */
export function rateShift(maxHz: number, fs: number): number {
  const c = lfoCoefficient(maxHz, fs);
  let k = 0;
  while (k < 30 && c * 2 ** (k + 1) < 0.98) k++;
  return k;
}

/**
 * Allocates a sine LFO and sets its rate.
 * - constant rate: header preset of LFOn_F (IS p.41: LFOn_F is settable by .SREG) with the DS_V1 p.13 value
 *   (2^31 - 1) * 2*pi*F / Fs, passed as the S.31 fraction 2*pi*F/Fs. Costs no instructions.
 * - controlled rate (normalized F / maxHz, maxHz = the rate param's max, see normalizeBound), every sample:
 *     MULTRI rate, c * 2^k   (IS p.21)  c = LFOn_F(maxHz) = 2*pi*maxHz/Fs, k = rateShift(maxHz, Fs)
 *     SRA ACC32, k           (IS p.17)  back down by 2^k
 *     CPY_SC LFOn_F, ACC32   (IS p.24; LFOn_F is R/W, IS p.41)
 *   c alone is tiny (0.0026 for 20 Hz at 48 kHz: 85.8 steps of the S.15 immediate, IS p.11, which the assembler
 *   truncates to 85, ADR-012), so a plain MULTRI rate, c ran 0.9% slow (20 Hz top; 0.5% at 32 kHz) and 2.1% slow
 *   (5 Hz top). Scaled up by 2^k the immediate keeps 15 bits: within 0.01% of the setting, for 1 instruction.
 *   `maxHz` must be the param's max: a block whose Speed stops at 5 Hz passing the default 20 Hz runs 4x fast.
 */
export function setupLfo(ctx: CodegenContext, rate: Operand, maxHz: number = RATE_MAX): LfoHandle {
  const lfo = ctx.alloc('lfo', { cls: 'sineLfo', lifetime: 'persistent' });
  const sym = 'sym' in lfo ? lfo.sym : 'lfo';
  const freq = { sym: `${sym}.F` };
  if (isImm(rate)) {
    const hz = Math.min(RATE_MAX, Math.max(RATE_MIN, rate.imm));
    ctx.preset(freq, lfoCoefficient(hz, ctx.sampleRate), 'S.31');
  } else {
    const k = rateShift(maxHz, ctx.sampleRate);
    ctx.comment('LFO rate from control');
    ctx.emit('multri', rate, { imm: s15(lfoCoefficient(maxHz, ctx.sampleRate) * 2 ** k) });
    if (k > 0) ctx.emit('sra', ACC, { imm: k });
    ctx.emit('cpy_sc', freq, ACC);
  }
  return { sel: lfo, sin: { sym: `${sym}.S` }, cos: { sym: `${sym}.C` } };
}
