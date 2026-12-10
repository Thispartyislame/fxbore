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
 * `target` (ACC32 by default, or a core register) holds the target. Moves s1 toward it and s2 toward s1 (each
 * x += k * (target - x)); leaves s2's new value in ACC32. 8 instructions; s1 and s2 must be persistent core
 * registers.
 *   SUBS target, s1; MULTRI ACC32, k; ADDS ACC32, s1; CPY_CC s1, ACC32  (IS p.15, p.21, p.15, p.23)
 *   SUBS ACC32, s2; MULTRI ACC32, k; ADDS ACC32, s2; CPY_CC s2, ACC32
 * The multiply keeps the 32 MSBs of the product (IS p.20-21; floor in our emulator), so a level falling toward 0
 * reaches exactly 0, and one rising toward 0x7FFFFFFF stops a few dozen steps short of it (about 1/k each stage).
 */
export function emitEase(emit: Emit, s1: Operand, s2: Operand, k: number, target: Operand = ACC): void {
  const kk = { imm: s15(k) };
  emit('subs', target, s1);
  emit('multri', ACC, kk);
  emit('adds', ACC, s1);
  emit('cpy_cc', s1, ACC);
  emit('subs', ACC, s2);
  emit('multri', ACC, kk);
  emit('adds', ACC, s2);
  emit('cpy_cc', s2, ACC);
}

/**
 * Start an ease where its target already is (ADR-030). `first` is a core register that holds all ones on the
 * program's first sample and 0 after it (see FIRST_SAMPLE in @fxstudio/graph); s1 and s2 are the ease's two
 * persistent registers, preset to 0. On the first sample this sets s1 = s2 = target, so the ease does not glide
 * in from 0; on every later sample it changes nothing. `target` must be a core register other than ACC32.
 *   AND target, first; OR ACC32, s1; CPY_CC s1, ACC32     (IS p.30, p.30, p.23)  s1 | (target & first)
 *   AND ACC32, first;  OR ACC32, s2; CPY_CC s2, ACC32                            s2 | (s1 & first)
 * 6 instructions, no registers. Relies only on header presets being in place when the program starts (.CREG,
 * IS p.45), as every preset does.
 */
export function emitEaseSnap(emit: Emit, first: Operand, s1: Operand, s2: Operand, target: Operand): void {
  emit('and', target, first);
  emit('or', ACC, s1);
  emit('cpy_cc', s1, ACC);
  emit('and', ACC, first);
  emit('or', ACC, s2);
  emit('cpy_cc', s2, ACC);
}
