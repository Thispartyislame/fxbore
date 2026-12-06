import type { EmulatorFactory } from '@fxstudio/contracts';
import { createEmulator } from '@fxstudio/fxcore-core';

/** A1's emulator, registered by id so the AudioWorklet can build it (ADR-010). */
export const FXCORE_EMULATOR_FACTORY: EmulatorFactory = {
  id: 'fxcore',
  create: (sampleRate) => createEmulator(sampleRate),
};
