// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';

export const SVF_FREQ_MIN = 20;
export const SVF_FREQ_MAX = 6000;
export const Q_MIN = 0.5;
export const Q_MAX = 10;

/**
 * Highest cutoff at sample rate `fs`. The filter's coefficient f = 2 sin(pi fc / fs) must stay where the loop is
 * stable for every Q in range; fs / 8 gives f = 0.765, and a grid check over f <= 0.765, Q 0.5..10 found the
 * largest pole radius 0.99995 (< 1, stable).
 */
export function svfLimit(fs: number): number {
  return Math.min(SVF_FREQ_MAX, fs / 8);
}

export function svfF(hz: number, fs: number): number {
  const fc = Math.min(Math.max(hz, SVF_FREQ_MIN), svfLimit(fs));
  return 2 * Math.sin((Math.PI * fc) / fs);
}

/**
 * Two-integrator state-variable filter (the classic digital "Chamberlin" form), per sample:
 *   lp = lp + f * bp
 *   hp = x - lp - q * bp        (q = 1 / Q)
 *   bp = bp + f * hp
 *   notch = hp + lp
 * Instructions:
 *   MULTRI bp, f  or MULTRR bp, fReg      (IS p.21 / p.20)
 *   ADDS ACC32, lp; CPY_CC lp, ACC32      (IS p.14, p.23)
 *   q * bp: MULTRI bp, q, or for q >= 1 MULTRI bp, q/2 then SLS ACC32, 1 (emitScale; IS p.21, p.16)
 *   CPY_CC t, ACC32; SUBS x, lp; SUBS ACC32, t; CPY_CC hp, ACC32   (IS p.15, saturating)
 *   MULTRI hp, f  or MULTRR hp, fReg; ADDS ACC32, bp; CPY_CC bp, ACC32
 *   out: lp, hp, notch = ADDS hp, lp, or band-pass scaled by q (so its peak is 0 dB at any Resonance).
 * Headroom: at resonance lp and bp reach about Q times the input, which would saturate the loop. The input is
 * shifted down by n = ceil(log2(Q)) bits first (SRA in, n, IS p.17), so the loop never overflows, and the
 * output is shifted back up with SLS out, n (IS p.16, saturating), so a resonant peak louder than full scale
 * clips cleanly at the output instead of inside the loop.
 * A bound cutoff arrives normalized (fc / 6000); f is then a straight line through the exact f at both ends of
 * the range (emitScale, ADDSI IS p.15), like the Tone Filter. f stays in range, so the filter stays stable.
 */
export function codegen(ctx: CodegenContext): void {
  const mode = String(ctx.paramValue('mode') ?? 'lowpass');
  const Q = Math.min(Q_MAX, Math.max(Q_MIN, Number(ctx.paramValue('q') ?? 0.707)));
  const q = 1 / Q;
  const fs = ctx.sampleRate;
  const input = ctx.input('in');
  const out = ctx.output('out');
  const lp = ctx.alloc('lp', { cls: 'coreReg', lifetime: 'persistent' });
  const bp = ctx.alloc('bp', { cls: 'coreReg', lifetime: 'persistent' });
  const hp = ctx.alloc('hp', { cls: 'coreReg', lifetime: 'sample' });
  const emit = emitter(ctx);
  const freq = ctx.param('freq');

  let f: Operand;
  if (isImm(freq)) {
    f = { imm: s15(svfF(freq.imm, fs)) };
  } else {
    const n0 = SVF_FREQ_MIN / SVF_FREQ_MAX;
    const n1 = svfLimit(fs) / SVF_FREQ_MAX;
    const f0 = svfF(SVF_FREQ_MIN, fs);
    const f1 = svfF(svfLimit(fs), fs);
    const slope = (f1 - f0) / (n1 - n0);
    ctx.comment(
      'State-variable filter: linked cutoff -> coefficient (straight line between the exact end points)',
    );
    emitScale(emit, freq, slope);
    emit('addsi', ACC, { imm: s15(f0 - slope * n0) });
    f = ctx.alloc('f', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', f, ACC);
  }
  const mulF = (x: Operand) => (isImm(f) ? emit('multri', x, f) : emit('multrr', x, f));

  const n = Math.max(0, Math.ceil(Math.log2(Q) - 1e-9));
  ctx.comment(`State-variable filter (${mode}), Q ${Q}${n ? `, ${n} bits of headroom` : ''}`);
  let x: Operand = input;
  if (n > 0) {
    x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });
    emit('sra', input, { imm: n });
    emit('cpy_cc', x, ACC);
  }
  mulF(bp);
  emit('adds', ACC, lp);
  emit('cpy_cc', lp, ACC);
  emitScale(emit, bp, q);
  emit('cpy_cc', hp, ACC);
  emit('subs', x, lp);
  emit('subs', ACC, hp);
  emit('cpy_cc', hp, ACC);
  mulF(hp);
  emit('adds', ACC, bp);
  emit('cpy_cc', bp, ACC);
  // Result into ACC32 (or a register), then undo the headroom shift.
  let y: Operand = ACC;
  switch (mode) {
    case 'highpass':
      y = hp;
      break;
    case 'bandpass':
      emitScale(emit, bp, q);
      break;
    case 'notch':
      emit('adds', hp, lp);
      break;
    default:
      y = lp;
  }
  if (n > 0) emit('sls', y, { imm: n });
  else if (y !== ACC) {
    emit('cpy_cc', out, y);
    return;
  }
  emit('cpy_cc', out, ACC);
}
