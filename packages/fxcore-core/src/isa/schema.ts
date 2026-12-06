/**
 * ISA table schema. Facts come from the "FX Core Instruction Set" document v1.2 (Sept 2025), cited
 * as "IS v1.2 p.N".
 *
 * Instruction word (IS v1.2 p.10): bits 31:25 = I field (instruction), bit 24 = 0,
 * bits 23:16 = R field, bits 15:0 = M field.
 */

/**
 * Operand kinds, named after the notation table on IS v1.2 p.11.
 * - `creg`     any core register: R0-R15, ACC32, FLAGS (5 bits)
 * - `cregna`   core register except FLAGS (destination registers) (5 bits)
 * - `mreg`     MR0-MR127 (7 bits)
 * - `sfr`      special function register number (6 bits)
 * - `simm16`   signed 16-bit integer (-32768..32767)
 * - `imm16`    unsigned 16-bit integer
 * - `imm5`     shift count 0..31
 * - `s15`      signed fraction S.15, -1.0 .. +1.0 - 2^-15 (16 bits)
 * - `s7`       signed fraction S.7, -1.0 .. +1.0 - 2^-7 (8 bits)
 * - `addr`     delay-memory address, 15 bits
 * - `offset`   forward jump offset to a label, 12 bits
 * - `chrsel`   CHR selector LFOn|SIN/COS|POS/NEG (4 bits)
 * - `pitchsel` PITCH selector RMPn|Lnnnn|XFn (6 bits)
 * - `setsel`   SET selector USERn|bit (6 bits)
 */
export type OperandKind =
  | 'creg'
  | 'cregna'
  | 'mreg'
  | 'sfr'
  | 'simm16'
  | 'imm16'
  | 'imm5'
  | 's15'
  | 's7'
  | 'addr'
  | 'offset'
  | 'chrsel'
  | 'pitchsel'
  | 'setsel';

/** Which instruction-word field an operand goes into. */
export type WordField = 'R' | 'M';

export interface OperandSpec {
  kind: OperandKind;
  field: WordField;
}

export interface InstructionEncoding {
  /** Word width in bits (32). */
  wordBits: number;
  /** Bits 31:24 of the word (I field plus the reserved 0 bit 24). */
  opcodeByte: number;
  /** Operands in source order and the field each one fills. Unused fields are 0. */
  operands: OperandSpec[];
}

/** How the result behaves on overflow, as stated by the IS. */
export type Arithmetic = 'saturating' | 'modulo' | 'n/a';

export interface IsaEntry {
  /** Lower-case mnemonic as written in source. */
  mnemonic: string;
  /** Operand kinds in source order (same order as `encoding.operands`). */
  operands: OperandKind[];
  encoding: InstructionEncoding | null;
  /** Clock (INSCLK) cost. Not given in IS v1.2: always null. */
  cycles: string | null;
  /** Our own short summary of what the instruction does. */
  summary: string | null;
  arithmetic: Arithmetic;
  /** true when the encoding and operands come from an official document. */
  verified: boolean;
  /** e.g. "IS v1.2 p.14". */
  source: string;
}
