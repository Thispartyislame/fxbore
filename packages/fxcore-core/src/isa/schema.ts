/**
 * ISA table schema. Filled from the FXCore programmer's manual once we have it (rule zero).
 * Until then every entry has `encoding: null` and `verified: false`.
 */

/**
 * Operand kinds. These are descriptive labels for how operands LOOK in source, inferred
 * from the official examples; they say nothing about encodings. UNVERIFIED.
 */
export type OperandKind =
  /** A core register r0..r15 (or an `.rn` alias of one), or acc32. */
  | 'coreReg'
  /** A memory-mapped register mr0..mr127 (or alias). */
  | 'mreg'
  /** A special-function register name (in0, out0, pot0_smth, flags...). */
  | 'sfr'
  /** A numeric constant expression. */
  | 'imm'
  /** A delay-memory reference: `.mem` name, optionally `+offset` or `#`/`!` suffix. */
  | 'mem'
  /** A selector built with `|` (e.g. `lfo0|sin`, `rmp0|l4096`, `user0|0`). */
  | 'selector'
  /** A jump target label. */
  | 'label'
  /** Not yet known: we only know an operand is present. */
  | 'unknown';

/** One bit field of an instruction word. Only ever filled from an official document. */
export interface EncodingField {
  name: string;
  /** Most significant bit position (inclusive). */
  msb: number;
  /** Least significant bit position (inclusive). */
  lsb: number;
  /** Fixed value for opcode fields; undefined for operand fields. */
  fixed?: number;
  /** Which operand (index) supplies this field. */
  operand?: number;
}

export interface InstructionEncoding {
  /** Word width in bits. */
  wordBits: number;
  fields: EncodingField[];
}

export interface IsaEntry {
  /** Lower-case mnemonic as written in source. */
  mnemonic: string;
  /** Operand kinds in order. Length = arity. */
  operands: OperandKind[];
  /** null until taken from the programmer's manual. Never guessed. */
  encoding: InstructionEncoding | null;
  /** Cycle / timing notes from the manual. */
  cycles: string | null;
  /** Short plain-language summary for the code pane. Written by us, not copied. */
  summary: string | null;
  /** true only when every field above comes from an official Experimental Noize document. */
  verified: boolean;
  /** Where the facts came from, e.g. "Programmer's manual rev 1.0 §4.3" or "observed in Complete_FXC". */
  source: string;
}
