// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { emitChoose, emitZones } from '../shared/bound.ts';
import { ACC, emitter, isImm, s15 } from '../shared/fx.ts';
import { setupLfo } from '../shared/lfo.ts';
import { emitMix } from '../util-mixer/codegen.ts';

/** The sweep moves each stage's 90-degree point between these frequencies. */
export const PH_SWEEP_LO_HZ = 150;
export const PH_SWEEP_HI_HZ = 2500;
export const PH_FEEDBACK_MAX = 80;
/**
 * Headroom shift. Each APMA/APMB stage keeps w = x - a * w1 in its MREG, which grows up to 1 / (1 + a) times the
 * input at low pitches: 1 / (1 - 0.981) = 52 at the 150 Hz end (6 bits), and feedback up to 80% adds up to
 * 1 / (1 - 0.8) = 5 (3 more bits). Shifting the input down 9 bits keeps every stage below full scale; 22 bits
 * of resolution are left, well beyond the 16-bit delay memory and audio path.
 */
export const PH_HEADROOM_BITS = 9;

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
 * Each stage is the IS v1.2 single-delay all-pass pair, which the manual suggests for phasers (p.36-37):
 *   APMA a, m    ACC32 = x - a * m (w), R15 = m          (IS p.36)
 *   APMB a, m    m = w, ACC32 = a * w + R15 (the output)  (IS p.37)
 * i.e. H(z) = (a + z^-1) / (1 + a z^-1). The allocator keeps R15 (PARAM0) free in programs that use them.
 *   a = aMid + depth * aHalf * sin: CPY_CS ACC32, LFOn_S (IS p.23, p.41); MULTRI ACC32, depth * aHalf
 *       (or MULTRR ACC32, depthReg then MULTRI ACC32, aHalf) (IS p.21, p.20); ADDSI ACC32, aMid (IS p.15);
 *       CPY_CC a, ACC32 (IS p.23)
 *   SRA in, 9 (IS p.17) headroom (see PH_HEADROOM_BITS)
 *   feedback: CPY_CC xs, ACC32; MULTRI last, fb or MULTRR last, fbReg; ADDS ACC32, xs (IS p.14)
 *   N x (APMA, APMB); with feedback CPY_CC last, ACC32
 *   SLS ACC32, 9 (IS p.16, saturating) back to full level, then the util.mixer dry/wet mix.
 * Stages on a control (a pot in three zones, a switch between two of the options): emitZones (2 boundaries,
 * 10 instructions, 2 registers) before the sweep, then all 6 stages run, the outputs after stages 2, 4 and 6 are
 * copied to registers (CPY_CC, IS p.23) and emitChoose picks one (7 instructions) before the feedback copy, so
 * the feedback loop follows the chosen chain. Against 4 fixed stages: +24 instructions, +5 core registers.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const stagesValue = ctx.paramValue('stages');
  const bound = stagesValue === undefined;
  const stages = bound ? 6 : Math.max(2, Math.min(6, Number(stagesValue) || 4));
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

  const mregs: Operand[] = Array.from({ length: stages }, (_, i) =>
    ctx.alloc(`ap${i}`, { cls: 'mreg', lifetime: 'persistent' }),
  );
  const a = ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' });

  ctx.comment(`Phaser: ${bound ? '2, 4 or 6 (from control)' : stages} all-pass stages swept by the LFO`);
  const masks = bound ? emitZones(ctx, emit, ctx.param('stages'), 3) : [];
  emit('cpy_cs', ACC, lfo.sin);
  if (isImm(depth)) {
    emit('multri', ACC, { imm: s15((depth.imm / 100) * aHalf) });
  } else {
    emit('multrr', ACC, depth);
    emit('multri', ACC, { imm: s15(aHalf) });
  }
  emit('addsi', ACC, { imm: s15(aMid) });
  emit('cpy_cc', a, ACC);

  emit('sra', input, { imm: PH_HEADROOM_BITS });
  const withFb = !(isImm(fb) && fb.imm === 0);
  const last = withFb ? ctx.alloc('last', { cls: 'coreReg', lifetime: 'persistent' }) : undefined;
  if (last) {
    const xs = ctx.alloc('xs', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', xs, ACC);
    if (isImm(fb)) emit('multri', last, { imm: s15(fb.imm / 100) });
    else emit('multrr', last, fb);
    emit('adds', ACC, xs);
  }
  const taps: Operand[] = [];
  mregs.forEach((m, i) => {
    emit('apma', a, m);
    emit('apmb', a, m);
    if (bound && i % 2 === 1) {
      const t = ctx.alloc(`tap${i + 1}`, { cls: 'coreReg', lifetime: 'sample' });
      emit('cpy_cc', t, ACC);
      taps.push(t);
    }
  });
  if (bound) emitChoose(ctx, emit, masks, taps, [true, true, true]);
  if (last) emit('cpy_cc', last, ACC);
  emit('sls', ACC, { imm: PH_HEADROOM_BITS });

  if (isImm(mix) && mix.imm >= 100) {
    emit('cpy_cc', out, ACC);
    return;
  }
  if (isImm(mix) && mix.imm <= 0) {
    emit('cpy_cc', out, input);
    return;
  }
  emitMix(emit, input, ACC, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
}
