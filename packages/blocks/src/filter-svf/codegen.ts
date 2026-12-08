// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitScale, emitter, isImm, s15 } from '../shared/fx.ts';
import { choiceIndex, emitChoose, emitZones, EXP2_GUARD } from '../shared/bound.ts';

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
 * Resonance on a control (register r = Q / 10): q/2 = 1 / (2Q) = 2^(-log2(r) - log2(20)) with LOG2; NEG;
 * ADDSI -log2(20)/32 - guard; EXP2; CPY_CC q2 (IS p.21, p.15, p.23; 0.99932 times the exact value, LOG2/EXP2
 * rounding UNVERIFIED). q * bp is then MULTRR bp, q2; SLS ACC32, 1 (IS p.20, p.16). The headroom is set for
 * the largest Resonance, Q = 10: n = 4 bits. +5 instructions, +1 register (+2 for the headroom copy).
 * Mode on a control: the four outputs in pot order low-pass, band-pass, high-pass, notch, each a quarter of
 * the travel (a switch picks the binding's off and on options; the app starts them at low-pass and band-pass). emitZones
 * (3 boundaries: 15 instructions, 3 registers), every output into a register, and emitChoose (a tree of three
 * XOR/AND/XOR picks; IS p.31, p.30). +31 instructions, +5 registers.
 */
export function codegen(ctx: CodegenContext): void {
  const MODES = ['lowpass', 'bandpass', 'highpass', 'notch'];
  const modeIdx = choiceIndex(ctx, 'mode', MODES);
  const mode = modeIdx === undefined ? 'mode from control' : MODES[modeIdx]!;
  const qOp = ctx.param('q');
  const Q = isImm(qOp) ? Math.min(Q_MAX, Math.max(Q_MIN, qOp.imm)) : Q_MAX;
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
  let q2: Operand | undefined;
  if (!isImm(qOp)) {
    ctx.comment('Resonance from control: q / 2 = 1 / (2 Q) = 2^-log2(2 Q)');
    emit('log2', qOp);
    emit('neg', ACC);
    emit('addsi', ACC, { imm: s15(-Math.log2(2 * Q_MAX) / 32 - EXP2_GUARD) });
    emit('exp2', ACC);
    q2 = ctx.alloc('q2', { cls: 'coreReg', lifetime: 'sample' });
    emit('cpy_cc', q2, ACC);
  }
  /** ACC32 = q * v. */
  const mulQ = (v: Operand) => {
    if (q2) {
      emit('multrr', v, q2);
      emit('sls', ACC, { imm: 1 });
    } else emitScale(emit, v, q);
  };
  const masks = modeIdx === undefined ? emitZones(ctx, emit, ctx.param('mode'), 4) : [];

  const n = Math.max(0, Math.ceil(Math.log2(Q) - 1e-9));
  const qText = q2 ? 'from control' : `${Q}`;
  ctx.comment(`State-variable filter (${mode}), Q ${qText}${n ? `, ${n} bits of headroom` : ''}`);
  let x: Operand = input;
  if (n > 0) {
    x = ctx.alloc('x', { cls: 'coreReg', lifetime: 'sample' });
    emit('sra', input, { imm: n });
    emit('cpy_cc', x, ACC);
  }
  mulF(bp);
  emit('adds', ACC, lp);
  emit('cpy_cc', lp, ACC);
  mulQ(bp);
  emit('cpy_cc', hp, ACC);
  emit('subs', x, lp);
  emit('subs', ACC, hp);
  emit('cpy_cc', hp, ACC);
  mulF(hp);
  emit('adds', ACC, bp);
  emit('cpy_cc', bp, ACC);
  // Result into ACC32 (or a register), then undo the headroom shift.
  let y: Operand = ACC;
  if (modeIdx === undefined) {
    ctx.comment('Pick the output: low-pass, band-pass, high-pass or notch');
    const bq = ctx.alloc('bq', { cls: 'coreReg', lifetime: 'sample' });
    const nt = ctx.alloc('nt', { cls: 'coreReg', lifetime: 'sample' });
    mulQ(bp);
    emit('cpy_cc', bq, ACC);
    emit('adds', hp, lp);
    emit('cpy_cc', nt, ACC);
    emitChoose(ctx, emit, masks, [lp, bq, hp, nt], [false, true, false, true]);
  } else {
    switch (mode) {
      case 'highpass':
        y = hp;
        break;
      case 'bandpass':
        mulQ(bp);
        break;
      case 'notch':
        emit('adds', hp, lp);
        break;
      default:
        y = lp;
    }
  }
  if (n > 0) emit('sls', y, { imm: n });
  else if (y !== ACC) {
    emit('cpy_cc', out, y);
    return;
  }
  emit('cpy_cc', out, ACC);
}
