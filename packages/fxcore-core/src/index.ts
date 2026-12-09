// Contract surface (docs/CONTRACTS.md)
export { toolchain } from './toolchain.ts';
export { compile, availableResources, MAXTEMPO_PRESET_SYM } from './compile.ts';
export type { CompileOptions, CompileResult } from './compile.ts';
export { createEmulator, EmulatorUnavailableError, EmulatorUnsupportedError, mulFrac } from './emulator.ts';
export { runProgram, DEFAULT_CONTROLS } from './runProgram.ts';
export type { ControlChange, RunProgramOptions, RunProgramResult } from './runProgram.ts';
export { FXCORE_LIMITS, INSCLKS_AT_48K } from './chip/limits.ts';

// Datasheet facts (DS_V1)
export {
  CORE_REGISTERS,
  SFRS,
  SFR_BY_NAME,
  REGISTER_BITS,
  FIXED_FORMATS,
  MISC_FACTS,
  lfoFrequencyCoefficient,
  rampFrequencyCoefficient,
  pitchShiftCoefficient,
  isSregSettable,
  SFR_ALIASES,
} from './chip/datasheet.ts';
export type {
  CoreRegisterInfo,
  SfrInfo,
  BitField,
  RegisterBits,
  PitchDelayLength,
} from './chip/datasheet.ts';

// Assembler front end
export { lex } from './asm/lexer.ts';
export type { Token, TokenKind, LexResult } from './asm/lexer.ts';
export { parseFxc } from './asm/parser.ts';
export type { ParseResult } from './asm/parser.ts';
export { evaluate, formatExpr, EXPR_FUNCTIONS } from './asm/expr.ts';
export type { EvalValue, Symbolic } from './asm/expr.ts';
export { classifyName, isPredefinedName, isCoreRegister, isMreg, isSfr } from './asm/names.ts';
export type { NameClass } from './asm/names.ts';
export type * from './asm/ast.ts';

// Encoder, disassembler, operand formats
export { encodeProgram, allocateMemory, presetRaw } from './asm/encoder.ts';
export type { EncodeResult, MemBlock } from './asm/encoder.ts';
export { disassembleWords } from './asm/disasm.ts';
export { convertNumeric, fractionBits, NUMERIC_FORMATS } from './asm/operands.ts';

// ISA table
export { ISA_TABLE, lookupIsa, lookupOpcode, isIsaVerified } from './isa/table.ts';
export { RESERVED_WORDS, reservedWordValue } from './isa/reserved.ts';
export type * from './isa/schema.ts';

// Intel HEX (generic) and the official FXCore .hex container
export * from './hex/intelHex.ts';
export {
  buildSections,
  hexToImage,
  sectionsToHex,
  sectionsDigest,
  packSfrWords,
  unpackSfrWords,
  SFR_DEFAULTS,
  REGION_ADDRESS,
} from './hex/image.ts';

// Golden-test plumbing
export * from './golden/harness.ts';
