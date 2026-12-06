/**
 * FAKE ChipLimits for UI development until A1 exports `FXCORE_LIMITS`. Values mirror docs/FXCORE_FACTS.md
 * where listed, but every Fact is marked `verified: false` here because this file is not the source of truth.
 */
import type { ChipLimits, Fact } from '@fxstudio/contracts';

const f = (value: number, source?: string): Fact<number> =>
  source ? { value, verified: false, source } : { value, verified: false };

export const FAKE_LIMITS: ChipLimits = {
  instructions: f(1024, 'DS_V1 p.7 (copied by UI fake)'),
  /** ≈3500 at 48 kHz; scaled linearly for other rates as a rough placeholder. */
  insclksPerSample: (sampleRate: number) =>
    f(Math.floor((3500 * 48000) / Math.max(1, sampleRate)), 'DS_V1 p.7 (approximate, UI fake)'),
  coreRegisters: f(16),
  mregs: f(128),
  delayMemoryWords: f(32768),
  sineLfos: f(4),
  rampLfos: f(2),
  pots: f(6),
  switches: f(5),
  userOutputs: f(2),
  programSlots: f(16),
};
