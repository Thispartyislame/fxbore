// Instructions cited to "FX Core Instruction Set" v1.2 (IS).
import type { CodegenContext } from '@fxstudio/contracts';
import { ACC, s15 } from '../shared/fx.ts';

export const DC_FREQ_MIN = 5;
export const DC_FREQ_MAX = 80;

/**
 * DC blocker: a one-pole high-pass with a very low cutoff. A slow average of the input (the "DC") is tracked
 * and subtracted:
 *   SUBS in, avg        ACC32 = x - avg, saturated            (IS p.15)
 *   MULTRI ACC32, k     k = 1 - e^(-2*pi*fc/fs) as S.15       (IS p.21; coefficient form IS p.45)
 *   ADDS ACC32, avg     avg + k(x - avg), saturated           (IS p.14)
 *   CPY_CC avg, ACC32                                         (IS p.23)
 *   SUBS in, avg        out = x - avg                         (IS p.15)
 *   CPY_CC out, ACC32                                         (IS p.23)
 * The cutoff is a fixed setting (not bindable): S.15 holds k to 1/32768, i.e. about 0.25 Hz at 48 kHz.
 */
export function codegen(ctx: CodegenContext): void {
  const fc = Math.min(DC_FREQ_MAX, Math.max(DC_FREQ_MIN, Number(ctx.paramValue('freq') ?? 10)));
  const input = ctx.input('in');
  const out = ctx.output('out');
  const avg = ctx.alloc('avg', { cls: 'coreReg', lifetime: 'persistent' });
  const k = s15(1 - Math.exp((-2 * Math.PI * fc) / ctx.sampleRate));
  ctx.comment(`DC blocker: subtract a ${fc} Hz running average`);
  ctx.emit('subs', input, avg);
  ctx.emit('multri', ACC, { imm: k });
  ctx.emit('adds', ACC, avg);
  ctx.emit('cpy_cc', avg, ACC);
  ctx.emit('subs', input, avg);
  ctx.emit('cpy_cc', out, ACC);
}
