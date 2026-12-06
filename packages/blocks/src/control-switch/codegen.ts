// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
// UNVERIFIED: whether SWnDB reads 1 or 0 while a footswitch is pressed. IS p.42 and DS_V1 p.19 name the bits
// but not their polarity (TAPDB is "0 if pressed", IS p.10; unconnected PIN inputs read 1, DS_V1 p.19). The
// `invert` param exists so a user can flip it; the default assumes 1 = on. Needs a hardware check.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, presetOf } from '../shared/fx.ts';

const SFR_SWITCH = { phys: 'SWITCH' }; // SFR 9, debounced inputs, 16 LSBs (IS p.40)

/**
 * Outputs a logic value: 0 (off) or 0x7FFFFFFF (on, the largest S.31 value, about 1.0).
 * momentary (follows the debounced bit SWnDB, bit n; IS p.42 masks SW0DB..SW4DB = 0x0001..0x0010):
 *   CPY_CS ACC32, SWITCH       (IS p.23)
 *   ANDI ACC32, 1 << n         (IS p.31)  -> 2^n or 0
 *   [invert] XORI ACC32, 1 << n (IS p.31)
 *   SLS ACC32, 31 - n          (IS p.16)  2^n << (31 - n) overflows and saturates to 0x7FFFFFFF; 0 stays 0
 * toggle (flips on each press pulse SWnPE, bit 10 + n; IS p.42 masks SW0PE..SW4PE = 0x0400..0x4000):
 *   CPY_CS ACC32, SWITCH; ANDI ACC32, 1 << (10 + n)
 *   SL ACC32, 21 - n           (IS p.16)  pulse bit -> bit 31
 *   SRA ACC32, 31              (IS p.17)  -> all ones or 0
 *   XOR ACC32, state           (IS p.31)  toggle
 *   CPY_CC state, ACC32        (IS p.23)
 *   [invert] INV ACC32         (IS p.30)
 *   SR ACC32, 1                (IS p.17)  all ones -> 0x7FFFFFFF, 0 -> 0
 * The toggle state starts at 0 through a header preset (.CREG, IS p.45).
 */
export function codegen(ctx: CodegenContext): void {
  const n = Math.max(0, Math.min(4, Number(ctx.paramValue('index') ?? 0)));
  const mode = String(ctx.paramValue('mode') ?? 'momentary');
  const invert = ctx.paramValue('invert') === true;
  const out = ctx.output('out');
  ctx.comment(`Switch ${n}: ${mode}${invert ? ', inverted' : ''}`);
  ctx.emit('cpy_cs', ACC, SFR_SWITCH);
  if (mode === 'toggle') {
    const state = ctx.alloc('state', { cls: 'coreReg', lifetime: 'persistent' });
    const preset = presetOf(ctx);
    if (!preset)
      throw new Error('this codegen context cannot set header presets (needed for the toggle state)');
    preset(state, 0, 'S.31');
    ctx.emit('andi', ACC, { imm: 1 << (10 + n) });
    ctx.emit('sl', ACC, { imm: 21 - n });
    ctx.emit('sra', ACC, { imm: 31 });
    ctx.emit('xor', ACC, state);
    ctx.emit('cpy_cc', state, ACC);
    if (invert) ctx.emit('inv', ACC);
    ctx.emit('sr', ACC, { imm: 1 });
  } else {
    ctx.emit('andi', ACC, { imm: 1 << n });
    if (invert) ctx.emit('xori', ACC, { imm: 1 << n });
    ctx.emit('sls', ACC, { imm: 31 - n });
  }
  ctx.emit('cpy_cc', out, ACC);
}
