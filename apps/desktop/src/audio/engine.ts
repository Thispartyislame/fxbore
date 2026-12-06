/**
 * Browser-only: builds the simulator's AudioEngine (A4's host + A1's emulator). Loaded with a dynamic import
 * from services.ts so Node tests never evaluate the worklet URL import.
 */
import { createAudioEngine } from '@fxstudio/audio';
import workletUrl from './worklet.ts?worker&url';
import { FXCORE_EMULATOR_FACTORY } from './factory.ts';
import type { SimEngineHandle } from '../services.ts';

/** Runs the context at the program's sample rate, so the emulator sees the rate the program was built for. */
export function createSimEngine(sampleRate: number): SimEngineHandle {
  const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate });
  const engine = createAudioEngine(ctx, FXCORE_EMULATOR_FACTORY, { workletUrl });
  return {
    engine,
    sampleRate: ctx.sampleRate,
    async close() {
      try {
        await engine.stop();
      } finally {
        if (ctx.state !== 'closed') await ctx.close();
      }
    },
  };
}
