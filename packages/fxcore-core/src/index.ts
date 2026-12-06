// Contract surface (docs/CONTRACTS.md)
export { toolchain, ENCODER_UNAVAILABLE } from './toolchain.ts';
export { compile, availableResources } from './compile.ts';
export type { CompileResult } from './compile.ts';
export { createEmulator, EmulatorUnavailableError } from './emulator.ts';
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

// ISA table
export { ISA_TABLE, lookupIsa, isIsaVerified } from './isa/table.ts';
export type * from './isa/schema.ts';

// Intel HEX (generic)
export * from './hex/intelHex.ts';

// Golden-test plumbing
export * from './golden/harness.ts';
