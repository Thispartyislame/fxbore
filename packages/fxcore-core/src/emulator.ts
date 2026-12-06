/**
 * Emulator (stub). Instruction semantics, saturation and timing are in the FXCore Instruction Set
 * document, which we do not have yet; every method that would need them throws a clear error.
 */
import type { Emulator } from '@fxstudio/contracts';

export class EmulatorUnavailableError extends Error {
  constructor(method: string) {
    super(
      `FXCore emulator: ${method}() is not available yet. Instruction behaviour comes from the ` +
        'FXCore Instruction Set document, which has not been provided.',
    );
    this.name = 'EmulatorUnavailableError';
  }
}

export function createEmulator(sampleRate: number): Emulator {
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) {
    throw new RangeError(`createEmulator: sample rate must be a positive number, got ${sampleRate}`);
  }
  const fail = (m: string): never => {
    throw new EmulatorUnavailableError(m);
  };
  return {
    sampleRate,
    load: () => fail('load'),
    reset: () => fail('reset'),
    setControls: () => fail('setControls'),
    process: () => fail('process'),
    userOutputs: () => fail('userOutputs'),
  };
}
