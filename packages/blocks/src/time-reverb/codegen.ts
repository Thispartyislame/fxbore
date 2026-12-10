// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitter, isImm, msToSamples, s15 } from '../shared/fx.ts';
import { emitAllpass, emitReadFixed, emitWriteTowardZero } from '../shared/delayline.ts';
import { emitMix } from '../util-mixer/codegen.ts';

/** Four parallel comb filters, ms. Different lengths so their echoes don't line up. */
export const REVERB_COMB_MS = [25.1, 26.9, 28.3, 29.7] as const;
/** Two all-pass diffusers in series, ms, gain REVERB_AP_GAIN. */
export const REVERB_AP_MS = [5.0, 1.7] as const;
export const REVERB_AP_GAIN = 0.5;
/** The input is turned down by this much before the combs, so four ringing combs don't clip at once. */
export const REVERB_INPUT_GAIN = 0.125;
/** Comb feedback = REVERB_G_MIN + REVERB_G_RANGE * Decay (0..1): 0.70 .. 0.98. */
export const REVERB_G_MIN = 0.7;
export const REVERB_G_RANGE = 0.28;
/** Tone 100% = interpolation fraction 0.5: each pass through a comb averages two neighbouring samples. */
export const REVERB_TONE_FRAC_MAX = 0.5;

/** Comb feedback for a Decay of `pct` percent. */
export function reverbFeedback(pct: number): number {
  return REVERB_G_MIN + (REVERB_G_RANGE * Math.min(100, Math.max(0, pct))) / 100;
}

/** Delay-line lengths in samples at `fs`: the four combs, then the two all-passes. */
export function reverbLengths(fs: number): { combs: number[]; allpasses: number[] } {
  return {
    combs: REVERB_COMB_MS.map((ms) => msToSamples(ms, fs)),
    allpasses: REVERB_AP_MS.map((ms) => msToSamples(ms, fs)),
  };
}

/**
 * Small reverb in the classic Schroeder layout: four feedback combs in parallel, then two all-pass diffusers in
 * series. xin = in / 8 (MULTRI, IS p.21; CPY_CC, IS p.23). For each comb c with D samples and feedback g:
 *   y = (1 - a) * line[D] + a * line[D + 1]: WRDLD ACC32, D; [ORI ACC32, a * 65536]; INTERP ACC32, line
 *       (IS p.28, p.30, p.38). The two-sample average a (Tone) is a gentle low-pass inside the loop, so highs
 *       die away faster than lows, as in a real room.
 *   CPY_CC y, ACC32; MULTRI ACC32, g (or MULTRR ACC32, gReg); ADDS ACC32, xin; WRDEL line, ACC32
 *       (IS p.23, p.21/p.20, p.14, p.27) — line gets xin + g * y
 *   sum += y: ADDS y, sum; CPY_CC sum, ACC32 (IS p.14, p.23); the first comb just copies.
 * Then sum goes through two all-passes (emitAllpass, gain 0.5) and the wet/dry mix (util.mixer's emitMix).
 * A controlled Decay sets g = 0.70 + 0.28 * decay with MULTRI, ADDSI, CPY_CC (IS p.21, p.15, p.23).
 * A controlled Tone (register t = tone / 100) gives the fraction bits once per sample: SR t, 16 (IS p.17) leaves
 * t * 32768 = round(0.5 * t * 65536) in bits 15:0 (within 1/65536 of the fixed value); CPY_CC fr, ACC32; then each
 * comb read is WRDLD ACC32, D; OR ACC32, fr (IS p.30); INTERP. +2 instructions and 1 core register.
 * Delay memory at 48 kHz: 1205 + 1291 + 1358 + 1426 + 240 + 82 samples, plus 2 per line = 5614 words (17%).
 */
export function codegen(ctx: CodegenContext): void {
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const decay = ctx.param('decay');
  const mix = ctx.param('mix');
  const toneOp = ctx.param('tone');
  const toneValue = ctx.paramValue('tone');
  const toneBound = toneValue === undefined && !isImm(toneOp);
  const tone = Math.min(100, Math.max(0, Number(toneValue ?? 30)));
  const frac = (REVERB_TONE_FRAC_MAX * tone) / 100;
  const lens = reverbLengths(fs);
  const emit = emitter(ctx);
  const xin = ctx.alloc('xin', { cls: 'coreReg', lifetime: 'sample' });
  const y = ctx.alloc('y', { cls: 'coreReg', lifetime: 'sample' });
  const sum = ctx.alloc('sum', { cls: 'coreReg', lifetime: 'sample' });
  const t = ctx.alloc('t', { cls: 'coreReg', lifetime: 'sample' });
  const combs = lens.combs.map((d, i) => ({
    d,
    line: ctx.alloc(`comb${i + 1}`, { cls: 'delay', size: d + 2, lifetime: 'persistent' }),
  }));
  const aps = lens.allpasses.map((d, i) => ({
    d,
    line: ctx.alloc(`ap${i + 1}`, { cls: 'delay', size: d + 2, lifetime: 'persistent' }),
  }));

  ctx.comment('Small reverb: 4 combs in parallel, then 2 all-passes');
  let g: ReturnType<CodegenContext['param']> = { imm: s15(isImm(decay) ? reverbFeedback(decay.imm) : 0) };
  if (!isImm(decay)) {
    const gReg = ctx.alloc('g', { cls: 'coreReg', lifetime: 'sample' });
    emit('multri', decay, { imm: REVERB_G_RANGE });
    emit('addsi', ACC, { imm: REVERB_G_MIN });
    emit('cpy_cc', gReg, ACC);
    g = gReg;
  }
  let fr: ReturnType<CodegenContext['param']> | undefined;
  if (toneBound) {
    fr = ctx.alloc('fr', { cls: 'coreReg', lifetime: 'sample' });
    emit('sr', toneOp, { imm: 16 });
    emit('cpy_cc', fr, ACC);
  }
  emit('multri', input, { imm: REVERB_INPUT_GAIN });
  emit('cpy_cc', xin, ACC);
  combs.forEach((c, i) => {
    if (fr) {
      emit('wrdld', ACC, { imm: c.d });
      emit('or', ACC, fr);
      emit('interp', ACC, c.line);
    } else emitReadFixed(emit, c.line, c.d, frac);
    emit('cpy_cc', i === 0 ? sum : y, ACC);
    emit(isImm(g) ? 'multri' : 'multrr', ACC, g);
    emit('adds', ACC, xin);
    emitWriteTowardZero(emit, t);
    emit('wrdel', c.line, ACC);
    if (i > 0) {
      emit('adds', y, sum);
      emit('cpy_cc', sum, ACC);
    }
  });
  aps.forEach((a, i) => {
    const last = i === aps.length - 1;
    emitAllpass(
      emit,
      () => emitReadFixed(emit, a.line, a.d),
      a.line,
      sum,
      { imm: REVERB_AP_GAIN },
      t,
      last ? ACC : sum,
    );
  });
  if (isImm(mix) && mix.imm <= 0) emit('cpy_cc', out, input);
  else if (isImm(mix) && mix.imm >= 100) emit('cpy_cc', out, ACC);
  else emitMix(emit, input, ACC, isImm(mix) ? { imm: s15(mix.imm / 100) } : mix, out);
}
