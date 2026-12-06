/**
 * Browser-only: builds the simulator's AudioEngine (A4's host + A1's emulator). Loaded with a dynamic import
 * from services.ts so Node tests never evaluate the worklet URL import.
 */
import type { AudioEngine } from '@fxstudio/contracts';
import { createAudioEngine } from '@fxstudio/audio';
import workletUrl from './worklet.ts?worker&url';
import { FXCORE_EMULATOR_FACTORY } from './factory.ts';

/** Runs the context at the program's sample rate, so the emulator sees the rate the program was built for. */
export function createSimEngine(sampleRate: number): AudioEngine {
  const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate });
  return createAudioEngine(ctx, FXCORE_EMULATOR_FACTORY, { workletUrl });
}
