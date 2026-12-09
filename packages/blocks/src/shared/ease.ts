// Instructions cited to "FX Core Instruction Set" v1.2 (IS), by page.
import type { Operand } from '@fxstudio/contracts';
import { ACC, s15, type Emit } from './fx.ts';

/**
 * A level that has to jump (a square tremolo's volume, the footswitch's bypass) moves through two one-pole
 * smoothers in a row (critically damped). One alone still starts with a sudden change of slope, which is heard as
 * a click on a sustained note when the edge lands away from the signal's zero crossing (ADR-028). Two in a row
 * start and end gently.
 *
 * Step response of two equal one-poles: 1 - (1 + t/tau) * e^(-t/tau). It reaches 10 % at t = 0.5318 tau and 90 %
 * at t = 3.8897 tau, so the 10-90 % time is 3.3579 tau.
 */
export const EASE_10_90_TAUS = 3.3579;

/** One-pole coefficient k for two-stage easing whose 10-90 % time is `ms` at sample rate `fs`. */
export function easeK(ms: number, fs: number): number {
  const tau = ms / 1000 / EASE_10_90_TAUS;
  return 1 - Math.exp(-1 / (tau * fs));
}

/**
 * ACC32 holds the target. Moves s1 toward it and s2 toward s1 (each x += k * (target - x)); leaves s2's new value
 * in ACC32. 8 instructions; s1 and s2 must be persistent core registers.
 *   SUBS ACC32, s1; MULTRI ACC32, k; ADDS ACC32, s1; CPY_CC s1, ACC32   (IS p.15, p.21, p.15, p.23)
 *   SUBS ACC32, s2; MULTRI ACC32, k; ADDS ACC32, s2; CPY_CC s2, ACC32
 * The multiply keeps the 32 MSBs of the product (IS p.20-21; floor in our emulator), so a level falling toward 0
 * reaches exactly 0, and one rising toward 0x7FFFFFFF stops a few dozen steps short of it (about 1/k each stage).
 */
export function emitEase(emit: Emit, s1: Operand, s2: Operand, k: number): void {
  const kk = { imm: s15(k) };
  emit('subs', ACC, s1);
  emit('multri', ACC, kk);
  emit('adds', ACC, s1);
  emit('cpy_cc', s1, ACC);
  emit('subs', ACC, s2);
  emit('multri', ACC, kk);
  emit('adds', ACC, s2);
  emit('cpy_cc', s2, ACC);
}
