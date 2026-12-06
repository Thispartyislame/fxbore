import type { Diagnostic, SourceOrigin } from './common.ts';

/** One line of an assembly program, with provenance for code-pane highlighting. */
export interface AsmLine {
  text: string;
  origin?: SourceOrigin;
}

/** Assembly source as produced by codegen (or written by hand). Always valid FXCore Asm syntax. */
export interface AsmProgram {
  name: string;
  lines: AsmLine[];
}

/** A value preloaded via the program header instead of costing instructions (brief §2, §4.2). */
export interface PresetValue {
  /** Register name as the assembler spells it, e.g. "r3", "mr12", "pot0_k". */
  target: string;
  /** Raw register bits, already converted to the target's fixed-point format. */
  raw: number;
}

/**
 * Opaque encoded section, exactly as sent to the chip and serialised into .hex.
 * Section ids and order are defined by A1 from the datasheet/programmer's manual.
 */
export interface ImageSection {
  id: string;
  bytes: Uint8Array;
}

/** An assembled, ready-to-run program. Produced only by fxcore-core (A1). */
export interface ProgramImage {
  imageVersion: 1;
  name: string;
  /** Encoded instruction words in program order. */
  instructions: Uint32Array;
  presets: PresetValue[];
  /** The byte-exact sections; source of truth for .hex export and programming. */
  sections: ImageSection[];
  /** Lowercase hex SHA-256 over sections (id + bytes, in order). Used for determinism and verify. */
  digest: string;
}

export interface ListingEntry {
  line: number;
  pc: number;
  word: number;
  origin?: SourceOrigin;
}

export interface AssembleResult {
  image?: ProgramImage;
  listing: ListingEntry[];
  diagnostics: Diagnostic[];
}

/** fxcore-core public surface (A1). */
export interface Toolchain {
  assemble(source: string, opts?: { name?: string }): AssembleResult;
  disassemble(image: ProgramImage): string;
  /** Intel HEX exactly as official FXCore Asm writes it (byte-identical). */
  toHex(image: ProgramImage): string;
  fromHex(hex: string): ProgramImage;
}
