import type { ChipLimits, Fact } from '@fxstudio/contracts';

const ds = (value: number, page: string): Fact<number> => ({
  value,
  verified: true,
  source: `DS_V1 p.${page}`,
});

/** The one budget point the datasheet gives: about 3500 INSCLKs per sample at 48 kHz (DS_V1 p.7). */
export const INSCLKS_AT_48K = 3500;

/**
 * FXCore resource limits, from the datasheet FXCore_DS_V1.
 */
export const FXCORE_LIMITS: ChipLimits = Object.freeze({
  instructions: ds(1024, '7'),
  /**
   * UNVERIFIED scaling. The datasheet (p.7) gives only one point, "approximately 3500 INSCLKs per sample
   * at 48 kHz", and says more are available at lower rates. We assume the budget scales inversely with
   * sample rate: round(3500 * 48000 / rate). Only the 48 kHz value is from the datasheet, and even that
   * one is approximate, so every result is `verified: false`.
   */
  insclksPerSample(sampleRate: number): Fact<number> {
    if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) {
      throw new RangeError(`insclksPerSample: sample rate must be a positive number, got ${sampleRate}`);
    }
    return {
      value: Math.round((INSCLKS_AT_48K * 48000) / sampleRate),
      verified: false,
      source: 'DS_V1 p.7 (~3500 at 48 kHz); scaled by 48000/rate, UNVERIFIED',
    };
  },
  coreRegisters: ds(16, '10'),
  mregs: ds(128, '11'),
  delayMemoryWords: ds(32768, '1, 12'),
  sineLfos: ds(4, '13'),
  rampLfos: ds(2, '13'),
  pots: ds(6, '1, 21'),
  switches: ds(5, '1, 18'),
  userOutputs: ds(2, '20'),
  programSlots: ds(16, '1, 7'),
});
