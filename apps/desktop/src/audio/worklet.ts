/*
 * AudioWorklet entry module for the simulator: A4's host processor running A1's real emulator (ADR-010).
 * Never imported by app code; engine.ts loads it with Vite's `?worker&url`.
 */
import { registerHostProcessor } from '@fxstudio/audio/register';
import { FXCORE_EMULATOR_FACTORY } from './factory.ts';

registerHostProcessor([FXCORE_EMULATOR_FACTORY]);
