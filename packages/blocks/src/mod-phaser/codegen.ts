// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { boundAsRate, boundAsSmoothChoice, emitChoose, emitZones } from '../shared/bound.ts';
import { ACC, emitter, isImm, lfoCoefficient, s15, type Emit } from '../shared/fx.ts';
import { RATE_MAX, RATE_MIN, rateShift, setupLfo, type LfoHandle } from '../shared/lfo.ts';
import { emitMix } from '../util-mixer/codegen.ts';

boundAsRate('mod.phaser', 'rate'); // Speed on a control: emitRateShape (bound.ts)
boundAsSmoothChoice('mod.phaser', 'range'); // only the LFO's speed changes: no fade on a switch (ADR-030)

/** The sweep moves each stage's 90-degree point between these frequencies. */
export const PH_SWEEP_LO_HZ = 150;
export const PH_SWEEP_HI_HZ = 2500;
/**
 * Top of the Feedback param. Level compensation: the stages pass every pitch at the same level, so with
 * feedback fb the loop y = A * (x + fb * y_prev) boosts the pitches where the chain (with the loop's one-sample
 * delay) comes round in phase by 1 / (1 - fb): +1.9 dB at 20%, +4.4 dB at 40%, +14 dB at 80%. The sweep brings
 * every pitch from about 150 Hz up through that point, so the measured peaks (emulator, steady sines, Mix 100%)
 * are exactly 1 / (1 - fb) and a real guitar's sustained notes clipped. Feeding the loop (1 - fb) * x instead of
 * x scales the shifted sound by (1 - fb), so its peak is the input level at every Feedback setting and the dry/wet
 * mix never exceeds it either. Feedback 0 emits no feedback code at all (unchanged).
 */
export const PH_FEEDBACK_MAX = 80;
/**
 * Headroom shift. Each APMA/APMB stage keeps w = x - a * w1 in its MREG, which grows up to 1 / (1 + a) times the
 * input at low pitches: 1 / (1 - 0.981) = 52 at the 150 Hz end (6 bits), and feedback up to 80% adds up to
 * 1 / (1 - 0.8) = 5 (3 more bits). Shifting the input down 9 bits keeps every stage below full scale; 22 bits
 * of resolution are left, well beyond the 16-bit delay memory and audio path.
 */
export const PH_HEADROOM_BITS = 9;
/** Top of the Speed param. Fast (x4) takes it to 20 Hz, the top of the LFO's design range (DS_V1 p.13-14). */
export const PH_RATE_MAX = 5;
/** The Speed range options and their multipliers. */
export const PH_RANGES = [
  { value: 'normal', mult: 1 },
  { value: 'fast', mult: 4 },
] as const;
/** The Stages options in order (index = option index of a bound Stages). */
export const PH_STAGES = ['2', '4', '6', '8'] as const;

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
 *   feedback: CPY_CC xs, ACC32; SUBS last, xs (IS p.15); MULTRI ACC32, fb or MULTRR ACC32, fbReg;
 *       ADDS ACC32, xs (IS p.14): the loop input is (1 - fb) * x + fb * last (level compensation, below)
 *   N x (APMA, APMB); with feedback CPY_CC last, ACC32
 *   SLS ACC32, 9 (IS p.16, saturating) back to full level, then the util.mixer dry/wet mix.
 * Stages on a control (a pot in four zones, a switch between two of the options): emitZones (3 boundaries,
 * 15 instructions, 3 registers) before the sweep, then all 8 stages run, the outputs after stages 2, 4, 6 and 8
 * are copied to registers (CPY_CC, IS p.23) and emitChoose picks one (11 instructions) before the feedback copy,
 * so the feedback loop follows the chosen chain. Against 4 fixed stages: +38 instructions, +6 core registers,
 * +4 MREGs.
 * Speed and Speed range: see phaserLfo.
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const stagesValue = ctx.paramValue('stages');
  const bound = stagesValue === undefined;
  const stages = bound ? 8 : Math.max(2, Math.min(8, Number(stagesValue) || 4));
  const input = ctx.input('in');
  const out = ctx.output('out');
  const depth = ctx.param('depth');
  const fb = ctx.param('feedback');
  const mix = ctx.param('mix');
  const emit = emitter(ctx);
  // `a` is free until the sweep writes it, so a bound Speed range borrows it for its shift (one register less).
  let a: Operand | undefined;
  const scratch = () => (a ??= ctx.alloc('a', { cls: 'coreReg', lifetime: 'sample' }));
  const lfo = phaserLfo(ctx, emit, scratch);

  const aLo = allpassCoefficient(PH_SWEEP_LO_HZ, fs);
  const aHi = allpassCoefficient(PH_SWEEP_HI_HZ, fs);
  const aMid = (aLo + aHi) / 2;
  const aHalf = (aHi - aLo) / 2;

  const mregs: Operand[] = Array.from({ length: stages }, (_, i) =>
    ctx.alloc(`ap${i}`, { cls: 'mreg', lifetime: 'persistent' }),
  );
  const aReg = scratch();

  ctx.comment(`Phaser: ${bound ? '2, 4, 6 or 8 (from control)' : stages} all-pass stages swept by the LFO`);
  const masks = bound ? emitZones(ctx, emit, ctx.param('stages'), PH_STAGES.length) : [];
  emit('cpy_cs', ACC, lfo.sin);
  if (isImm(depth)) {
    emit('multri', ACC, { imm: s15((depth.imm / 100) * aHalf) });
  } else {
    emit('multrr', ACC, depth);
    emit('multri', ACC, { imm: s15(aHalf) });
  }
  emit('addsi', ACC, { imm: s15(aMid) });
  emit('cpy_cc', aReg, ACC);

  emit('sra', input, { imm: PH_HEADROOM_BITS });
  const withFb = !(isImm(fb) && fb.imm === 0);
  const last = withFb ? ctx.alloc('last', { cls: 'coreReg', lifetime: 'persistent' }) : undefined;
  let xs: Operand | undefined;
  if (last) {
    // Level-compensated feedback: x + fb * (last - x) = (1 - fb) * x + fb * last (see PH_FEEDBACK_MAX).
    xs = ctx.alloc('xs', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', xs, ACC);
    emit('subs', last, xs);
    if (isImm(fb)) emit('multri', ACC, { imm: s15(fb.imm / 100) });
    else emit('multrr', ACC, fb);
    emit('adds', ACC, xs);
  }
  const taps: Operand[] = [];
  mregs.forEach((m, i) => {
    emit('apma', aReg, m);
    emit('apmb', aReg, m);
    if (bound && i % 2 === 1) {
      // xs is done once the feedback is added, so it holds the first tap.
      const t = i === 1 && xs ? xs : ctx.alloc(`tap${i + 1}`, { cls: 'coreReg', lifetime: 'sample' });
      emit('cpy_cc', t, ACC);
      taps.push(t);
    }
  });
  if (bound) emitChoose(ctx, emit, masks, taps, [true, true, true, true]);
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

/**
 * The phaser's sine LFO, at Speed x the Speed range multiplier (Normal x1, Fast x4).
 * - Speed and range fixed: a header preset of LFOn_F (setupLfo), no instructions. Fast presets 4 x Speed,
 *   clamped to RATE_MAX (20 Hz, DS_V1 p.13-14); with Speed at most 5 Hz it never needs the clamp.
 * - Speed on a control (register r = F / PH_RATE_MAX): X = MULTRI r, c * 2^k (IS p.21), c the LFOn_F value
 *   of PH_RATE_MAX (DS_V1 p.13), k as large as S.15 allows (10 at 48 kHz), then SRA ACC32, k (IS p.17) for
 *   Normal or SRA ACC32, k - 2 for Fast (x4, exact), then CPY_SC LFOn_F, ACC32 (IS p.24). The shift keeps the
 *   rate within 0.005% of the setting (a plain MULTRI r, c would be up to 2% off).
 * - Range on a control (2 zones, emitZones: 5 instructions, 1 register), Speed fixed: LFOn_F values for Normal
 *   and Fast preset in two registers as d = normal XOR fast and fast, then AND d, mask; XOR ACC32, fast
 *   (IS p.30-31) picks one bit-exactly; CPY_SC LFOn_F, ACC32. 3 instructions, 2 registers. LFOn_F is also
 *   preset to Normal for the very first sample.
 * - Both on controls: s = ANDI mask, 2 (IS p.31: 2 for Normal, 0 for Fast); X as above; SRA ACC32, k - 2;
 *   SRAR ACC32, s (IS p.17) shifts Normal down 2 more bits, so both choices equal the fixed-range code exactly.
 */
function phaserLfo(ctx: CodegenContext, emit: Emit, scratch: () => Operand): LfoHandle {
  const rate = ctx.param('rate');
  const rangeValue = ctx.paramValue('range');
  const rangeBound = rangeValue === undefined;
  const mult = PH_RANGES.find((r) => r.value === rangeValue)?.mult ?? 1;
  if (isImm(rate) && !rangeBound) {
    const hz = Math.max(RATE_MIN, Math.min(PH_RATE_MAX, rate.imm));
    return setupLfo(ctx, { imm: Math.min(RATE_MAX, hz * mult) });
  }
  const lfo = ctx.alloc('lfo', { cls: 'sineLfo', lifetime: 'persistent' });
  const sym = 'sym' in lfo ? lfo.sym : 'lfo';
  const freq = { sym: `${sym}.F` };
  const handle = { sel: lfo, sin: { sym: `${sym}.S` }, cos: { sym: `${sym}.C` } };
  const fs = ctx.sampleRate;
  if (isImm(rate)) {
    const hz = Math.max(RATE_MIN, Math.min(PH_RATE_MAX, rate.imm));
    ctx.comment('LFO speed range from control');
    const [mask] = emitZones(ctx, emit, ctx.param('range'), PH_RANGES.length, 'range');
    const normal = lfoCoefficient(hz, fs);
    const fast = lfoCoefficient(Math.min(RATE_MAX, hz * 4), fs);
    const d = ctx.alloc('rangeXor', { cls: 'coreReg', lifetime: 'persistent' });
    const f = ctx.alloc('rangeFast', { cls: 'coreReg', lifetime: 'persistent' });
    // d = the XOR of the two 32-bit patterns the assembler makes of the fractions: truncate(v * (2^31 - 1))
    // (A1, ADR-012), as an integer preset; f is the same S.31 fraction the fixed Fast range presets.
    ctx.preset(d, (s31Bits(normal) ^ s31Bits(fast)) >>> 0, 'int');
    ctx.preset(f, fast, 'S.31');
    // The LFO steps with LFOn_F before the program's first CPY_SC (UNVERIFIED on hardware; the emulator does
    // this): start it at Normal, so Normal matches the fixed range exactly. With the range on Fast at power-up the
    // first step is the Normal one, a phase offset of 3 Normal steps (2e-4 rad at 0.5 Hz), inaudible.
    ctx.preset(freq, normal, 'S.31');
    emit('and', d, mask!);
    emit('xor', ACC, f);
    emit('cpy_sc', freq, ACC);
    return handle;
  }
  const c = lfoCoefficient(PH_RATE_MAX, fs);
  const k = phaserRateShift(fs);
  ctx.comment(rangeBound ? 'LFO rate and speed range from controls' : 'LFO rate from control');
  let s: Operand | undefined;
  if (rangeBound) {
    const [mask] = emitZones(ctx, emit, ctx.param('range'), PH_RANGES.length, 'range');
    emit('andi', mask!, { imm: 2 });
    s = scratch();
    emit('cpy_cc', s, ACC);
  }
  emit('multri', rate, { imm: s15(c * 2 ** k) });
  if (s) {
    emit('sra', ACC, { imm: k - 2 });
    emit('srar', ACC, s);
  } else {
    emit('sra', ACC, { imm: mult === 4 ? k - 2 : k });
  }
  emit('cpy_sc', freq, ACC);
  return handle;
}

/** Bits of the S.31 fraction v as the official assembler makes them (A1, ADR-012). */
function s31Bits(v: number): number {
  return Math.trunc(v * (2 ** 31 - 1)) >>> 0;
}

/** The shift k of the bound-Speed path at `fs` (rateShift of PH_RATE_MAX, as every setupLfo user). */
export function phaserRateShift(fs: number): number {
  return rateShift(PH_RATE_MAX, fs);
}
