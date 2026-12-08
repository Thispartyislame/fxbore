// Instructions cited to "FX Core Instruction Set" v1.2 (IS) and the FXCore datasheet FXCore_DS_V1 (DS).
//
// User outputs (DS p.1, p.20; IS p.38): the chip has two output pins, USER0 and USER1, that a program writes
// with SET USERn|N, CREG: bit N of the core register goes to the pin. SET is the only way to write them (DS
// p.20). Each pin can sink or source up to 10 mA (DS p.3 pin table, p.20; p.5: below 0.4 V low, above 2.4 V high).
// UNVERIFIED (not stated in DS_V1 or IS v1.2):
// - whether bit = 1 drives the pin high (we assume so: "bit N ... will be written to the pin", IS p.38);
// - whether a high pin lights the LED: that depends on how the pedal wires the LED (to ground or to the
//   supply). The MIT-licensed Sandbox test program `both-led-on.fxc` sets bit 0 to 1 to turn both LEDs on,
//   which suggests high = lit on that pedal; not tried on Steve's pedal. The `invert` param covers the other;
// - the pins' state before the program first writes them (the program header has USR0/USR1 bits, SFR word 11
//   per "Communicating with the FXCore"; their position is not documented, so we never preset them).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { choiceIndex, emitPick, emitZones } from '../shared/bound.ts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { chipIndex } from '../shared/numbering.ts';

const SFR_TAPTEMPO: Operand = { phys: 'TAPTEMPO' }; // SFR 45: samples between the last two taps (IS p.41, p.47)
const FLAGS: Operand = { phys: 'FLAGS' }; // read-only core register; bit 1 TAPPE = tap pressed this sample (IS p.10)
const TAPPE = 0x0002; // IS p.10, p.42

/** `USERn|31`: the SET selector for light n (0 or 1) and bit 31, the sign bit (IS p.38, p.42: USER0 0x00, USER1 0x20). */
function userSel(n: number): Operand {
  return { phys: `USER${n}|31` };
}

/**
 * LED (User Out). Every program pass ends with SET USERn|31 on a value whose sign bit (bit 31) says "lit".
 *
 * follow, Signal from a pot/switch/LFO/wire (a register holding 0..1, fx.ts paramScale for %), with a 1/64
 * hysteresis below the turn-on point (the Schmitt trigger of emitZones, ADR-019) so a signal resting on the
 * point with a little noise doesn't flicker: on once sig >= threshold, off again only once sig < threshold - 1/64.
 * A persistent register `dark` holds all ones while dark (preset all ones, so the light starts dark):
 *   SR dark, 7              (IS p.17)  2^-6 (= 1/64, less one LSB) while dark, 0 while lit
 *   SUBS sig, ACC32         (IS p.15)  sig - 1/64 while dark
 *   ADDSI ACC32, -(threshold - 1/64)  (IS p.15)  negative while dark and sig < threshold, or lit and
 *                                      sig < threshold - 1/64
 *   SRA ACC32, 31; CPY_CC dark, ACC32 (IS p.17, p.23)  the new state, sign bit set while dark
 *   INV ACC32               (IS p.30)  sign bit set while lit (left out when inverted)
 *   SET USERn|31, ACC32     (IS p.38)
 *   4 instructions and 1 core register more than without hysteresis (that was ADDSI, INV, SET).
 * follow, Signal a fixed value: lit or dark is known now, so the value is made without a register:
 *   ANDI ACC32, 0           (IS p.31)  ACC32 = 0 (dark);  then INV ACC32 (IS p.30) for lit;  then SET
 * tap (blink in time with the tap tempo, lit for the first half of each beat; IS p.47-48 tap tempo):
 *   CPY_CS t, TAPTEMPO      (IS p.23)  T = samples per beat
 *   ADDI n, 1; CPY_CC n, ACC32          (IS p.14, p.23)  n counts samples since the beat started
 *   ANDI FLAGS, TAPPE; SL ACC32, 30; CPY_CC m, ACC32    (IS p.31, p.16)  sign bit set on the sample the tap
 *                                       button goes down, so the blink restarts with your foot
 *   SUB t, n; ADDI ACC32, -1                            (IS p.15, p.14)  T - n - 1: negative once n reaches T
 *   OR ACC32, m; SRA ACC32, 31                          (IS p.30, p.17)  all ones when n >= T or tapped
 *   INV ACC32; AND ACC32, n; CPY_CC n, ACC32            (IS p.30)  n = 0 then, else n (no jumps needed),
 *                                       so n runs 0 .. T-1 and the light blinks once every T samples
 *   SL n, 1; SUB ACC32, t   (IS p.16, p.15)  2n - T: negative (lit) in the first half of the beat
 *   [INV ACC32 when inverted]; SET USERn|31, ACC32
 *   Before any taps T is the starting tap tempo from the program header (SFR word 8, "Communicating with the
 *   FXCore"), which the official assembler sets to 0 unless a program presets it; T = 0 keeps the light dark.
 *   Taps further apart than MAXTEMPO samples start over (IS p.47); its header default is 32767, about 0.68 s at
 *   48 kHz; lowering raises it so taps up to 2 s apart count (raiseMaxTempo). Integer counting: n never exceeds T.
 *
 * Turn-on point on a control (register thr, 0..1), with the same hysteresis: SUBS ACC32, thr; ADDSI ACC32, 1/64
 * in place of the ADDSI (IS p.15). With a fixed Signal s: ADDS thr, ACC32 (thr + 1/64 while dark); NEG ACC32;
 * ADDSI ACC32, s + 1/64 (IS p.14, p.21, p.15): negative (dark) while thr > s, or once lit only while
 * thr > s + 1/64.
 * Mode on a control (a switch: off = follow, on = tap; a pot: lower / upper half): emitZones (5 instructions, 1
 * register), then both modes run every sample (so the tap counter keeps time while following), the tap result is
 * kept in a register, and emitPick (XOR/AND/XOR, IS p.31, p.30) chooses it or the follow result before the
 * [INV] and SET. Worst case 33 instructions, 6 core registers.
 */
export function codegen(ctx: CodegenContext): void {
  const n = chipIndex(ctx.paramValue('led'), 2); // user number 1..2 -> USER0..USER1
  const modeIdx = choiceIndex(ctx, 'mode', ['follow', 'tap']);
  const invert = ctx.paramValue('invert') === true;
  const sel = userSel(n);
  const light = `Light ${n + 1} (USER${n})`;

  if (modeIdx === undefined) {
    ctx.comment(`${light}: follows a signal or blinks with the tap tempo, picked by a control`);
    const emit = emitter(ctx);
    const [below] = emitZones(ctx, emit, ctx.param('mode'), 2, 'mode');
    emitTap(ctx);
    const tapSign = ctx.alloc('tapsign', { cls: 'coreReg', lifetime: 'sample' });
    ctx.emit('cpy_cc', tapSign, ACC);
    if (emitFollow(ctx, false) === 'dark') ctx.emit('inv', ACC);
    emitPick(emit, below!, ACC, tapSign);
    if (invert) ctx.emit('inv', ACC);
    ctx.emit('set', sel, ACC);
    return;
  }
  if (modeIdx === 1) {
    ctx.comment(`${light}: blinks with the tap tempo${invert ? ', inverted' : ''}`);
    emitTap(ctx);
    if (invert) ctx.emit('inv', ACC);
    ctx.emit('set', sel, ACC);
    return;
  }
  const sign = emitFollow(ctx, invert, light);
  if (sign === 'dark' && !invert) ctx.emit('inv', ACC);
  if (sign === 'lit' && invert) ctx.emit('inv', ACC);
  ctx.emit('set', sel, ACC);
}

/** Tap mode, up to ACC32 = 2n - T: the sign bit is set (lit) in the first half of the beat. */
function emitTap(ctx: CodegenContext): void {
  const count = ctx.alloc('count', { cls: 'coreReg', lifetime: 'persistent' });
  const t = ctx.alloc('beat', { cls: 'coreReg', lifetime: 'sample' });
  const m = ctx.alloc('tapped', { cls: 'coreReg', lifetime: 'sample' });
  ctx.preset(count, 0, 'int');
  ctx.emit('cpy_cs', t, SFR_TAPTEMPO);
  ctx.emit('addi', count, { imm: 1 });
  ctx.emit('cpy_cc', count, ACC);
  ctx.emit('andi', FLAGS, { imm: TAPPE });
  ctx.emit('sl', ACC, { imm: 30 });
  ctx.emit('cpy_cc', m, ACC);
  ctx.emit('sub', t, count);
  ctx.emit('addi', ACC, { imm: -1 });
  ctx.emit('or', ACC, m);
  ctx.emit('sra', ACC, { imm: 31 });
  ctx.emit('inv', ACC);
  ctx.emit('and', ACC, count);
  ctx.emit('cpy_cc', count, ACC);
  ctx.emit('sl', count, { imm: 1 });
  ctx.emit('sub', ACC, t);
}

/** Hysteresis of follow mode below the turn-on point, as a fraction of the signal's range (ADR-019's 1/64). */
export const LED_HYSTERESIS = 1 / 64;

/**
 * Follow mode into ACC32. Returns what its sign bit means: 'lit' (set while lit), 'dark' (set while dark), or
 * 'final' when Signal and Turn-on point are both fixed: then ACC32 is already the finished value, `invert`
 * included (ANDI ACC32, 0 and [INV], as before). `light` names the light for the comment.
 */
function emitFollow(ctx: CodegenContext, invert: boolean, light?: string): 'lit' | 'dark' | 'final' {
  const signal = ctx.param('signal');
  const thrOp = ctx.param('threshold');
  const thrValue = ctx.paramValue('threshold');
  const thrBound = thrValue === undefined && !isImm(thrOp);
  const threshold = Math.min(99, Math.max(1, Number(thrValue ?? 50))) / 100;
  const say = (s: string) => {
    if (light) ctx.comment(`${light}: ${s}`);
  };
  if (isImm(signal) && !thrBound) {
    const lit = signal.imm / 100 >= threshold !== invert;
    say(`always ${lit ? 'on' : 'off'}`);
    ctx.emit('andi', ACC, { imm: 0 });
    if (lit) ctx.emit('inv', ACC);
    return light ? 'final' : 'lit';
  }
  const h = LED_HYSTERESIS;
  const dark = ctx.alloc('dark', { cls: 'coreReg', lifetime: 'persistent' });
  ctx.preset(dark, -1, 'int'); // all ones: the light starts dark
  const below = invert ? 'below' : 'at or above';
  if (isImm(signal)) {
    say(
      `on while the point set by a control is ${invert ? 'above' : 'at or below'} ${signal.imm}%, 1/64 hysteresis`,
    );
    ctx.emit('sr', dark, { imm: 7 });
    ctx.emit('adds', thrOp, ACC);
    ctx.emit('neg', ACC);
    ctx.emit('addsi', ACC, { imm: s15(signal.imm / 100 + h) });
  } else if (thrBound) {
    say(`on while the signal is ${below} the point set by a control, 1/64 hysteresis`);
    ctx.emit('sr', dark, { imm: 7 });
    ctx.emit('subs', signal, ACC);
    ctx.emit('subs', ACC, thrOp);
    ctx.emit('addsi', ACC, { imm: h });
  } else {
    say(`on while the signal is ${below} ${Math.round(threshold * 100)}%, off again 1/64 below it`);
    ctx.emit('sr', dark, { imm: 7 });
    ctx.emit('subs', signal, ACC);
    ctx.emit('addsi', ACC, { imm: s15(-(threshold - h)) });
  }
  ctx.emit('sra', ACC, { imm: 31 });
  ctx.emit('cpy_cc', dark, ACC);
  return 'dark';
}
