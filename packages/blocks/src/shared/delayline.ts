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
 * Reads at a controlled position: `ctl` in 0..1 picks a delay of ctl * dMax samples, with interpolation.
 *   MULTRI ctl, dMax / 32768   (IS p.21) puts ctl * dMax into bits 30:16 and the fraction into bits 15:0
 *   INTERP ACC32, line          (IS p.38)
 * dMax must be below 32768. The line must hold dMax + 2 words.
 */
export function emitReadControlled(emit: Emit, line: Operand, ctl: Operand, dMax: number): void {
  emit('multri', ctl, { imm: s15(dMax / 32768) });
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
