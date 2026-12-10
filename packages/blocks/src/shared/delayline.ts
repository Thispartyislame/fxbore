// Delay-memory helpers shared by the time-domain blocks. Every instruction is cited to "FX Core Instruction Set"
// v1.2 (IS) by page.
import type { Operand } from '@fxstudio/contracts';
import { ACC, isImm, s15, type Emit } from './fx.ts';

/**
 * ACC32 = the sample written `d` samples ago into the line whose head is `line`, plus `frac` (0..1) of the
 * step to the sample before it (linear interpolation):
 *   WRDLD ACC32, d       (IS p.28) d into bits 31:16, zeros below
 *   [ORI ACC32, f16]     (IS p.30) f16 = round(frac * 65536) into bits 15:0; "WRDLD immediately followed by
 *                        ORI" loads a 32-bit value (IS p.28)
 *   INTERP ACC32, line   (IS p.38) [line + d] + ([line + d + 1] - [line + d]) * frac
 * Offsets from the head read older samples (IS p.50: write low, read high). The line must hold d + 2 words,
 * because INTERP also reads the sample after the offset.
 */
export function emitReadFixed(emit: Emit, line: Operand, d: number, frac = 0): void {
  emit('wrdld', ACC, { imm: d });
  const f16 = Math.round(frac * 65536);
  if (f16 > 0) emit('ori', ACC, { imm: Math.min(65535, f16) });
  emit('interp', ACC, line);
}

/**
 * ACC32 = ctl * samples * 2^-15, i.e. ctl * samples in bits 30:16 and the fraction of a sample in bits 15:0, the
 * read offset INTERP takes (IS p.38). `ctl` in 0..1; `samples` (need not be whole) below 32768.
 *   MULTRI ctl, samples * 2^j / 32768   (IS p.21)
 *   [SRA ACC32, j]                      (IS p.17) only when samples is not a whole number of S.15 steps
 * The assembler makes an S.15 immediate of trunc(v * (2^31 - 1)) >> 16 (ADR-012), so k / 32768 itself would come
 * out as k - 1: a whole-number scale (every line length, and every multi-tap share at 48 and 32 kHz) is written
 * half a step up and lands on k exactly, with no extra instruction. Otherwise j (as large as S.15 allows) keeps
 * the scale to 15 bits, rounded to the nearest step: at most 2^-16 of the scale off, which is 0.0002 sample at
 * a 300 ms tap. Before, the scale came out one step low: echoes were up to one sample early at the top of the
 * line (BINDABILITY.md, "Delay time on a control: accuracy").
 */
export function emitDelayOffset(emit: Emit, ctl: Operand, samples: number): void {
  let j = 0;
  if (!Number.isInteger(samples)) {
    while (j < 15 && !Number.isInteger(samples * 2 ** j) && samples * 2 ** (j + 1) < 32767) j++;
  }
  const k = Math.min(32766, Math.round(samples * 2 ** j));
  emit('multri', ctl, { imm: (k + 0.5) / 32768 });
  if (j > 0) emit('sra', ACC, { imm: j });
}

/**
 * Reads at a controlled position: `ctl` in 0..1 picks a delay of ctl * dMax samples, with interpolation.
 *   emitDelayOffset ctl, dMax   MULTRI (and SRA when dMax is not whole), ctl * dMax in bits 30:16 and the
 *                               fraction in bits 15:0 (IS p.21, p.17)
 *   INTERP ACC32, line          (IS p.38)
 * dMax must be below 32768. The line must hold dMax + 2 words.
 */
export function emitReadControlled(emit: Emit, line: Operand, ctl: Operand, dMax: number): void {
  emitDelayOffset(emit, ctl, dMax);
  emit('interp', ACC, line);
}

/**
 * Schroeder all-pass with gain g on a delay line of D samples:
 *   w[n] = x[n] - g * w[n - D]      (written into the line)
 *   y[n] = g * w[n] + w[n - D]
 * so H(z) = (g + z^-D) / (1 + g z^-D): every pitch passes at the same level, only its timing changes. This is
 * the same arithmetic as the IS all-pass pair APA/APB (IS p.35: ACC32 = [tail] * -g + ACC32, then
 * [head] = ACC32, ACC32 = ACC32 * g + [tail]).
 *
 * The IS pair cannot be used yet: APA needs the *tail* address of the line (`name#`, IS p.50) and the IR
 * (contracts 0.7.0) can only name the head of a delay block. So the tail is read with `read` (emitReadFixed or
 * emitReadControlled), then:
 *   CPY_CC t, ACC32                (IS p.23)  t = w[n - D]
 *   MULTRI t, -g ; ADDS ACC32, x   (IS p.21, p.14) or, for a register g: MULTRR t, g ; SUBS x, ACC32 (p.20, p.15)
 *   WRDEL line, ACC32              (IS p.27)  w[n], kept to its 16 MSBs (S.15 in memory, IS p.50)
 *   MULTRI ACC32, g or MULTRR ACC32, g; ADDS ACC32, t   (IS p.21 / p.20, p.14)
 *   [CPY_CC dst, ACC32]            (IS p.23) unless dst is ACC32
 * The sums saturate (ADDS, SUBS). `g` is an `{ imm }` in -1..1 or a register.
 */
export function emitAllpass(
  emit: Emit,
  read: () => void,
  line: Operand,
  x: Operand,
  g: Operand,
  t: Operand,
  dst: Operand,
): void {
  read();
  emit('cpy_cc', t, ACC);
  if (isImm(g)) {
    emit('multri', t, { imm: s15(-g.imm) });
    emit('adds', ACC, x);
  } else {
    emit('multrr', t, g);
    emit('subs', x, ACC);
  }
  emit('wrdel', line, ACC);
  if (isImm(g)) emit('multri', ACC, { imm: s15(g.imm) });
  else emit('multrr', ACC, g);
  emit('adds', ACC, t);
  if (!('phys' in dst && dst.phys === 'ACC32')) emit('cpy_cc', dst, ACC);
}

/**
 * Round a feedback write toward zero (ADR-030). A write keeps the 16 MSBs of ACC32 (DS_V1 p.10; WRDEL, IS p.27),
 * which rounds down (toward minus infinity) in our emulator, by half a word on average. Inside a feedback loop with
 * gain g that bias builds up to a constant offset of about half a word / (1 - g): a reverb at Decay 100 kept
 * -50 dBFS of DC for ever. Rounding to nearest instead leaves small tones that never die (limit cycles: -60 dBFS
 * in the same reverb). Rounding toward zero makes every pass round the size of the value down, so a loop whose
 * gain is below 1 always dies out to exactly 0:
 *   CPY_CC t, ACC32; SRA ACC32, 31; ANDI ACC32, 0xFFFF; ADD ACC32, t   (IS p.23, p.17, p.31, p.14)
 * adds 0xFFFF (just under one word) to a negative value only, so its 16 MSBs round up, toward zero. ADD wraps, but a
 * negative value plus 0xFFFF can't. ACC32 must hold the value to write; it then holds the adjusted value. `t` is a
 * scratch core register. 4 instructions.
 * UNVERIFIED (question for Steve): how the chip rounds on a delay write. Whatever it does, this makes the stored
 * value round toward zero if the chip truncates (our reading of "top 16 bits", DS_V1 p.10); if it rounds to
 * nearest, the result is still within a word of what it was.
 */
export function emitWriteTowardZero(emit: Emit, t: Operand): void {
  emit('cpy_cc', t, ACC);
  emit('sra', ACC, { imm: 31 });
  emit('andi', ACC, { imm: 0xffff });
  emit('add', ACC, t);
}
