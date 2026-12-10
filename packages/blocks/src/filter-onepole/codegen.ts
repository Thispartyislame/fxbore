// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext, Operand } from '@fxstudio/contracts';
import { ACC, emitScale, isImm, s15, emitter } from '../shared/fx.ts';
import { choiceIndex, emitPick, emitZones, q15 } from '../shared/bound.ts';

export const FREQ_MIN = 20;
export const FREQ_MAX = 20000;

/** Highest usable cutoff: a bit under half the sample rate. */
function fLimit(fs: number): number {
  return Math.min(FREQ_MAX, 0.45 * fs);
}

/**
 * Smoothing coefficient k for y += k * (x - y). IS p.45 gives e^(-2*pi*f*t) as the single-pole IIR
 * coefficient a in y = (1 - a) * x + a * y, so k = 1 - a.
 */
export function onePoleK(hz: number, fs: number): number {
  const f = Math.min(Math.max(hz, FREQ_MIN), fLimit(fs));
  return 1 - Math.exp((-2 * Math.PI * f) / fs);
}

/**
 * Step G of the bilinear (pre-warped) one-pole whose -3 dB point is exactly `hz`: g = tan(pi f / fs),
 * G = g / (1 + g). Used by filter.tilt (ADR-030).
 */
export function onePoleG(hz: number, fs: number): number {
  const f = Math.min(Math.max(hz, FREQ_MIN), fLimit(fs));
  const g = Math.tan((Math.PI * f) / fs);
  return g / (1 + g);
}

/**
 * Coefficient k for the high-pass x - y (ADR-030), chosen so the high-pass is -3 dB exactly at `hz`. With a = 1 - k
 * the high-pass is a (1 - z^-1) / (1 - a z^-1); |H|^2 = 1/2 at w = 2 pi f / fs gives
 * a^2 (3 - 4 cos w) + 2 a cos w - 1 = 0, whose root in 0..1 is a = 1 / (cos w + sqrt((1 - cos w)(3 - cos w))).
 * onePoleK made the high-pass -6 dB at 5 kHz and -17.6 dB at 20 kHz instead of -3 dB. The low-pass keeps onePoleK
 * (within 0.15 dB of -3 dB up to 5 kHz at 48 kHz).
 */
export function onePoleHpK(hz: number, fs: number): number {
  const f = Math.min(Math.max(hz, FREQ_MIN), fLimit(fs));
  const cw = Math.cos((2 * Math.PI * f) / fs);
  return 1 - 1 / (cw + Math.sqrt((1 - cw) * (3 - cw)));
}

/**
 * One-pole low/high-pass.
 *   SUBS in, y        ACC32 = x - y, saturated        (IS p.15)
 *   MULTRI ACC32, k   or MULTRR ACC32, kReg           (IS p.21 / p.20)
 *   ADDS ACC32, y     ACC32 = y + k(x - y), saturated (IS p.14)
 *   CPY_CC y, ACC32                                    (IS p.23)
 * Low-pass outputs y; high-pass outputs x - y (SUBS again), with its own k (onePoleHpK) so it too is -3 dB at
 * Cutoff. With Mode on a control each mode keeps its own k: a fixed Cutoff's two k are header presets
 * (0 instructions), a linked Cutoff computes both lines; emitPick (XOR, AND, XOR) then CPY_CC picks one with the
 * same mask as the output (+4 instructions and +3 registers; +7 and +1 with the Cutoff linked too).
 * A bound cutoff arrives normalized (f / 20000). The coefficient is then a straight line through the exact
 * k at both ends of the range (MULTRI/SLS via emitScale, ADDSI IS p.15), so a pot sweeps it smoothly but is
 * only exact at its ends.
 * Mode on a control (low-pass in the first half of a pot's travel, high-pass in the second; a switch: off =
 * low-pass, on = high-pass): emitZones (5 instructions, 1 register), then hp = x - y into the output register
 * and emitPick between y and hp (SUBS, CPY_CC, XOR, AND, XOR, CPY_CC; IS p.15, p.23, p.31, p.30). +9
 * instructions, +1 register.
 */
export function codegen(ctx: CodegenContext): void {
  const modeIdx = choiceIndex(ctx, 'mode', ['lowpass', 'highpass']);
  const mode = modeIdx === undefined ? 'low/high-pass from control' : modeIdx === 1 ? 'highpass' : 'lowpass';
  const input = ctx.input('in');
  const out = ctx.output('out');
  const y = ctx.alloc('state', { cls: 'coreReg', lifetime: 'persistent' });
  const freq = ctx.param('freq');
  const fs = ctx.sampleRate;
  const emit = emitter(ctx);

  const masks = modeIdx === undefined ? emitZones(ctx, emit, ctx.param('mode'), 2) : [];
  /** The coefficient for `kf` (onePoleK or onePoleHpK): an immediate, or a straight line in a register. */
  const coef = (kf: (hz: number, fs: number) => number, local: string): Operand => {
    if (isImm(freq)) return { imm: s15(kf(freq.imm, fs)) };
    const n0 = FREQ_MIN / FREQ_MAX;
    const n1 = fLimit(fs) / FREQ_MAX;
    const k0 = kf(FREQ_MIN, fs);
    const k1 = kf(fLimit(fs), fs);
    const slope = (k1 - k0) / (n1 - n0);
    ctx.comment('One-pole: linked cutoff -> coefficient (straight line between the exact end points)');
    emitScale(emit, freq, slope);
    ctx.emit('addsi', ACC, { imm: s15(k0 - slope * n0) });
    const r = ctx.alloc(local, { cls: 'coreReg', lifetime: 'sample' });
    ctx.emit('cpy_cc', r, ACC);
    return r;
  };
  let k: Operand;
  if (modeIdx !== undefined) k = coef(modeIdx === 1 ? onePoleHpK : onePoleK, 'k');
  else {
    // Mode on a control: each mode keeps its own coefficient (ADR-030), picked with the same mask as the output.
    const reg = (op: Operand, local: string): Operand => {
      if (!isImm(op)) return op;
      const r = ctx.alloc(local, { cls: 'coreReg', lifetime: 'persistent' });
      ctx.preset(r, q15(op.imm), 'S.31');
      return r;
    };
    const kl = reg(coef(onePoleK, 'k'), 'klp');
    const kh = reg(coef(onePoleHpK, 'khp'), 'khp');
    emitPick(emit, masks[0]!, kl, kh);
    k = isImm(freq) ? ctx.alloc('kmode', { cls: 'coreReg', lifetime: 'sample' }) : kl; // the line is spent
    ctx.emit('cpy_cc', k, ACC);
  }

  ctx.comment(`One-pole ${mode}: y += k * (x - y)`);
  ctx.emit('subs', input, y);
  if (isImm(k)) ctx.emit('multri', ACC, k);
  else ctx.emit('multrr', ACC, k);
  ctx.emit('adds', ACC, y);
  ctx.emit('cpy_cc', y, ACC);
  if (modeIdx === undefined) {
    ctx.emit('subs', input, y);
    ctx.emit('cpy_cc', out, ACC);
    emitPick(emit, masks[0]!, y, out);
    ctx.emit('cpy_cc', out, ACC);
  } else if (mode === 'highpass') {
    ctx.emit('subs', input, y);
    ctx.emit('cpy_cc', out, ACC);
  } else {
    ctx.emit('cpy_cc', out, ACC);
  }
}
