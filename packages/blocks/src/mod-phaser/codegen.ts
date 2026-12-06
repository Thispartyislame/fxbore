// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';

/** The sweep moves each stage's 90-degree point between these frequencies. */
export const PH_SWEEP_LO_HZ = 150;
export const PH_SWEEP_HI_HZ = 2500;
export const PH_FEEDBACK_MAX = 80;

/**
 * Coefficient of a first-order all-pass H(z) = (a + z^-1) / (1 + a z^-1) whose phase is -90 degrees at `hz`
 * (bilinear transform of (s - w) / (s + w)): a = (tan(pi f / fs) - 1) / (tan(pi f / fs) + 1).
 */
export function allpassCoefficient(hz: number, fs: number): number {
  const t = Math.tan((Math.PI * Math.min(hz, 0.45 * fs)) / fs);
  return (t - 1) / (t + 1);
}

/**
 * Phaser: a chain of first-order all-pass filters whose coefficient an LFO sweeps, mixed with the dry sound.
 *
 * IS v1.2 does have all-pass instructions (APMA/APMB, p.36-37, a single-delay all-pass in an MREG). This block
 * uses plain instructions instead, because the emulator does not run the all-pass group yet, so APMA/APMB code
 * could not be heard in the simulator or tested. Each stage is the direct form
 *   y[n] = a * (x[n] - y[n-1]) + x[n-1]
 * and stage i's previous output is stage i+1's previous input, so N stages keep N + 1 states s0..sN.
 * The chain runs at half level (MULTRI in, 0.5) so the differences cannot overflow, and the output is doubled
 * at the end with SLS (saturating).
 *   a = aMid + depth * aHalf * sin:  CPY_CS ACC32, LFOn_S (IS p.23, p.41); MULTRI ACC32, depth * aHalf
 *        (or MULTRR ACC32, depthReg then MULTRI ACC32, aHalf) (IS p.21, p.20); ADDSI ACC32, aMid (IS p.15);
 *        CPY_CC a, ACC32 (IS p.23)
 *   half input: MULTRI in, 0.5; CPY_CC xh, ACC32
 *   feedback:   MULTRI sN, fb or MULTRR sN, fbReg; ADDS ACC32, xh; CPY_CC t, ACC32  (IS p.14)
 *   stage i:    SUBS cur, s_i (IS p.15); MULTRR ACC32, a (IS p.20); ADDS ACC32, s_(i-1) (IS p.14);
 *               CPY_CC s_(i-1), cur; CPY_CC t, ACC32 (last stage: CPY_CC sN, ACC32)
 *   mix:        SUBS ACC32, xh; MULTRI ACC32, mix or MULTRR ACC32, mixReg; ADDS ACC32, xh;
 *               SLS ACC32, 1 (IS p.16); CPY_CC out, ACC32
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const stages = Math.max(2, Math.min(6, Number(ctx.paramValue('stages') ?? 4) || 4));
  const input = ctx.input('in');
  const out = ctx.output('out');
  const depth = ctx.param('depth');
  const fb = ctx.param('feedback');
  const mix = ctx.param('mix');
  const lfo = setupLfo(ctx, ctx.param('rate'));
  const emit = emitter(ctx);

  const aLo = allpassCoefficient(PH_SWEEP_LO_HZ, fs);
  const aHi = allpassCoefficient(PH_SWEEP_HI_HZ, fs);
  const aMid = (aLo + aHi) / 2;
  const aHalf = (aHi - aLo) / 2;

  const s: Operand[] = Array.from({ length: stages + 1 }, (_, i) =>
    ctx.alloc(`s${i}`, { cls: 'coreReg', lifetime: 'persistent' }),
  );
  const a = ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' });
  const xh = ctx.alloc('xh', { cls: 'coreReg', lifetime: 'sample' });
  const t = ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' });
  const sN = s[stages] as Operand;

  ctx.comment(`Phaser: ${stages} all-pass stages swept by the LFO`);
  emit('cpy_cs', ACC, lfo.sin);
  if (isImm(depth)) {
    emit('multri', ACC, { imm: s15((depth.imm / 100) * aHalf) });
  } else {
    emit('multrr', ACC, depth);
    emit('multri', ACC, { imm: s15(aHalf) });
  }
  emit('addsi', ACC, { imm: s15(aMid) });
  emit('cpy_cc', a, ACC);

  emit('multri', input, { imm: 0.5 });
  emit('cpy_cc', xh, ACC);
  let cur: Operand = xh;
  if (!(isImm(fb) && fb.imm === 0)) {
    if (isImm(fb)) emit('multri', sN, { imm: s15(fb.imm / 100) });
    else emit('multrr', sN, fb);
    emit('adds', ACC, xh);
    emit('cpy_cc', t, ACC);
    cur = t;
  }
  for (let i = 1; i <= stages; i++) {
    emit('subs', cur, s[i] as Operand);
    emit('multrr', ACC, a);
    emit('adds', ACC, s[i - 1] as Operand);
    emit('cpy_cc', s[i - 1] as Operand, cur);
    if (i < stages) {
      emit('cpy_cc', t, ACC);
      cur = t;
    } else {
      emit('cpy_cc', sN, ACC);
    }
  }

  if (isImm(mix) && mix.imm <= 0) {
    emit('cpy_cc', out, input);
    return;
  }
  if (!(isImm(mix) && mix.imm >= 100)) {
    emit('subs', ACC, xh);
    if (isImm(mix)) emit('multri', ACC, { imm: s15(mix.imm / 100) });
    else emit('multrr', ACC, mix);
    emit('adds', ACC, xh);
  }
  emit('sls', ACC, { imm: 1 });
  emit('cpy_cc', out, ACC);
}
