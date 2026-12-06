/** Typed AST for FXCore assembly source. Syntax only: nothing here encodes instructions. */

export interface Span {
  /** 1-based line. */
  line: number;
  /** 1-based column. */
  col: number;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '^' | '&' | '|' | '<<' | '>>';
export type UnaryOp = '-' | '+';
/**
 * Postfix markers on delay-memory names, as used in the official examples (`ap1#`, `delay!`).
 * UNVERIFIED meaning: comments in the examples suggest `#` is the end of a `.mem` block and
 * `!` is its length; the assembler guide will confirm.
 */
export type MemSuffix = '#' | '!';

export type Expr = (
  | { kind: 'number'; value: number; text: string; span: Span }
  | { kind: 'ident'; name: string; span: Span }
  | { kind: 'memref'; name: string; suffix: MemSuffix; span: Span }
  | { kind: 'unary'; op: UnaryOp; operand: Expr; span: Span }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr; span: Span }
  | { kind: 'call'; fn: string; args: Expr[]; span: Span }
) & {
  /** Set when the source wrapped this expression in parentheses (matters for preset conversion). */
  paren?: true;
};

export type DirectiveName = 'rn' | 'equ' | 'mem' | 'sreg' | 'creg' | 'mreg';

export interface DirectiveStmt {
  kind: 'directive';
  directive: DirectiveName;
  /** Name being defined (`.rn`, `.equ`, `.mem`) or register being preset (`.sreg`, `.creg`, `.mreg`). */
  name: string;
  nameSpan: Span;
  /** `.rn` target register name. */
  target?: string;
  /** Value expression for every directive except `.rn`. */
  value?: Expr;
  span: Span;
}

export interface InstructionStmt {
  kind: 'instruction';
  /** Lower-cased mnemonic. */
  mnemonic: string;
  /** Mnemonic as written. */
  mnemonicText: string;
  operands: Expr[];
  /** 0-based position among instructions in source order. Not a verified program counter. */
  index: number;
  span: Span;
}

export interface LabelStmt {
  kind: 'label';
  name: string;
  /** Index of the next instruction (see InstructionStmt.index). */
  index: number;
  span: Span;
}

export type Statement = DirectiveStmt | InstructionStmt | LabelStmt;

export type SymbolKind = 'equ' | 'rn' | 'mem' | 'label';

export interface SymbolEntry {
  kind: SymbolKind;
  /** Name as first written. Lookups are case-insensitive (UNVERIFIED, see README). */
  name: string;
  line: number;
  /** `.equ`: evaluated value when it reduces to a number. `.mem`: size in words. `label`: instruction index. */
  value?: number;
  /** `.equ` / `.mem` expression. */
  expr?: Expr;
  /** `.rn`: register the alias names. */
  target?: string;
}

/** A register preset from `.sreg`, `.creg` or `.mreg` (header data; packing format unknown). */
export interface PresetDirective {
  directive: 'sreg' | 'creg' | 'mreg';
  /** Register as written in the directive. */
  target: string;
  /** Physical register after resolving `.rn` aliases (lower case). */
  resolvedTarget: string;
  expr: Expr;
  /** Engineering value when the expression reduces to a number. Fixed-point conversion is NOT done here. */
  value?: number;
  line: number;
}

export interface AsmAst {
  statements: Statement[];
  /** Keyed by lower-cased name. */
  symbols: Map<string, SymbolEntry>;
  presets: PresetDirective[];
  instructionCount: number;
}
