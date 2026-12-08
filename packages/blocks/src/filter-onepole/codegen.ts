// Instructions cited to "FX Core Instruction Set" v1.2 (IS). Pending A1 review of operand encoding.
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, emitScale, isImm, s15, emitter } from '../shared/fx.ts';
import { choiceIndex, emitPick, emitZones } from '../shared/bound.ts';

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
 * One-pole low/high-pass.
 *   SUBS in, y        ACC32 = x - y, saturated        (IS p.15)
 *   MULTRI ACC32, k   or MULTRR ACC32, kReg           (IS p.21 / p.20)
 *   ADDS ACC32, y     ACC32 = y + k(x - y), saturated (IS p.14)
 *   CPY_CC y, ACC32                                    (IS p.23)
 * Low-pass outputs y; high-pass outputs x - y (SUBS again).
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

  let k = freq;
  if (!isImm(freq)) {
    const n0 = FREQ_MIN / FREQ_MAX;
    const n1 = fLimit(fs) / FREQ_MAX;
    const k0 = onePoleK(FREQ_MIN, fs);
    const k1 = onePoleK(fLimit(fs), fs);
    const slope = (k1 - k0) / (n1 - n0);
    ctx.comment('One-pole: linked cutoff -> coefficient (straight line between the exact end points)');
    emitScale(emit, freq, slope);
    ctx.emit('addsi', ACC, { imm: s15(k0 - slope * n0) });
    k = ctx.alloc('k', { cls: 'coreReg', lifetime: 'sample' });
    ctx.emit('cpy_cc', k, ACC);
  } else {
    k = { imm: s15(onePoleK(freq.imm, fs)) };
  }

  const masks = modeIdx === undefined ? emitZones(ctx, emit, ctx.param('mode'), 2) : [];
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
