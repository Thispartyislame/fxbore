import { PassthroughEmulator } from './passthrough.ts';
import type { EmulatorFactory } from './protocol.ts';

export const PASSTHROUGH_FACTORY: EmulatorFactory = {
  id: 'passthrough',
  create: (sampleRate) => new PassthroughEmulator(sampleRate),
};
