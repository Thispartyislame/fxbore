/**
 * Chip facts. A1 fills the real values from docs/reference/ (datasheet). Each value
 * carries `verified` so the UI and tests can tell datasheet facts from placeholders.
 */
export interface Fact<T> {
  value: T;
  /** true only once checked against an official Experimental Noize document. */
  verified: boolean;
  /** Document + section/page, e.g. "Datasheet rev 1.3 §5.2". */
  source?: string;
}

export interface ChipLimits {
  instructions: Fact<number>;
  coreRegisters: Fact<number>;
  mregs: Fact<number>;
  delayMemoryWords: Fact<number>;
  sineLfos: Fact<number>;
  rampLfos: Fact<number>;
  pots: Fact<number>;
  switches: Fact<number>;
  userOutputs: Fact<number>;
  programSlots: Fact<number>;
}

export type ResourceKind = 'instructions' | 'coreRegs' | 'mregs' | 'delayWords' | 'sineLfos' | 'rampLfos';

/** Named fixed-point format. Names and bit layouts come from the datasheet (ADR-002). */
export interface FixedFormat {
  name: string; // e.g. "S.31", "S1.14" -- exact set defined by A1 from docs
  signed: boolean;
  intBits: number;
  fracBits: number;
  wordBits: number;
  verified: boolean;
}
