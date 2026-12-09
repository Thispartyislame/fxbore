/**
 * AST -> 32-bit instruction words (IS v1.2 p.10 word format, per-instruction Encoding lines).
 *
 * Facts used, all IS v1.2: word layout I=31:25, bit 24 = 0, R=23:16, M=15:0 (p.10); register
 * codes (p.9); SFR numbers (pp.40-41); reserved-word values (pp.41-43); `.mem NAME SIZE` reserves
 * SIZE+1 words, NAME = head, NAME# = tail, NAME! = SIZE (pp.45, 50); jumps are forward only
 * (pp.31-33).
 *
 * UNVERIFIED (not stated in IS v1.2; golden outputs will settle each):
 * - delay blocks are laid out in declaration order starting at address 0, back to back, and
 *   NAME# = NAME + SIZE;
 * - rounding of fractions and the integer/fraction rule for presets (see operands.ts, presetRaw).
 */
import type { Diagnostic, ListingEntry, PresetValue } from '@fxstudio/contracts';
import { SFR_ALIASES, SFR_BY_NAME, isSregSettable } from '../chip/datasheet.ts';
import { FXCORE_LIMITS } from '../chip/limits.ts';
import { reservedWordValue } from '../isa/reserved.ts';
import { lookupIsa } from '../isa/table.ts';
import type { OperandKind } from '../isa/schema.ts';
import type { AsmAst, Expr, InstructionStmt, PresetDirective } from './ast.ts';
import { evaluate, isSymbolic } from './expr.ts';
import type { Resolver } from './expr.ts';
import { isCoreRegister, isMreg } from './names.ts';
import { convertNumeric, FRACTION_MAX, s31Bits } from './operands.ts';

export interface MemBlock {
  name: string;
  /** Head (write) address. */
  base: number;
  /** Declared SIZE; the block occupies SIZE+1 words. */
  size: number;
}

export interface EncodeResult {
  words: Uint32Array;
  listing: ListingEntry[];
  presets: PresetValue[];
  memory: MemBlock[];
  diagnostics: Diagnostic[];
}

export const DELAY_WORDS = FXCORE_LIMITS.delayMemoryWords.value;

const err = (code: string, message: string, detail: string, line: number): Diagnostic => ({
  severity: 'error',
  code,
  message,
  detail,
  line,
});

/** Allocate `.mem` blocks in declaration order (UNVERIFIED layout). */
export function allocateMemory(ast: AsmAst, diagnostics: Diagnostic[]): MemBlock[] {
  const blocks: MemBlock[] = [];
  let next = 0;
  for (const s of ast.statements) {
    if (s.kind !== 'directive' || s.directive !== 'mem') continue;
    const sym = ast.symbols.get(s.name.toLowerCase());
    if (sym?.kind !== 'mem' || sym.line !== s.span.line || sym.value === undefined) continue;
    const block = { name: sym.name, base: next, size: sym.value };
    next += sym.value + 1;
    if (next > DELAY_WORDS) {
      diagnostics.push(
        err(
          'ASM_DELAY_MEMORY_FULL',
          `There is not enough delay memory for "${sym.name}". All delay blocks together can use at most ${DELAY_WORDS} words.`,
          `.mem blocks need ${next} words (each block takes SIZE+1), but the chip has ${DELAY_WORDS} (DS_V1 p.12, IS v1.2 p.50).`,
          s.span.line,
        ),
      );
    }
    blocks.push(block);
  }
  return blocks;
}

/** Physical name of a register operand after following `.rn` aliases. */
function physicalName(ast: AsmAst, e: Expr): string | undefined {
  if (e.kind !== 'ident') return undefined;
  const sym = ast.symbols.get(e.name.toLowerCase());
  if (sym?.kind === 'rn') return (sym.target ?? '').toLowerCase();
  if (sym) return undefined;
  return e.name.toLowerCase();
}

export function cregCode(name: string): number | undefined {
  if (isCoreRegister(name)) return Number(name.slice(1));
  if (name === 'acc32') return 16;
  if (name === 'flags') return 17;
  return undefined;
}

/** Does this expression (through .equ) contain a literal written with a decimal point? */
function hasDecimalLiteral(ast: AsmAst, e: Expr, seen = new Set<string>()): boolean {
  switch (e.kind) {
    case 'number':
      return e.text.includes('.');
    case 'ident': {
      const key = e.name.toLowerCase();
      const sym = ast.symbols.get(key);
      if (sym?.kind !== 'equ' || !sym.expr || seen.has(key)) return false;
      seen.add(key);
      return hasDecimalLiteral(ast, sym.expr, seen);
    }
    case 'memref':
      return false;
    case 'unary':
      return hasDecimalLiteral(ast, e.operand, seen);
    case 'binary':
      return hasDecimalLiteral(ast, e.left, seen) || hasDecimalLiteral(ast, e.right, seen);
    case 'call':
      return e.args.some((a) => hasDecimalLiteral(ast, a, seen));
  }
}

/**
 * Preset value -> raw 32 bits. UNVERIFIED rule: a whole-number result written without any decimal
 * point is stored as a plain integer (e.g. `.creg r0 0x7FFFFFFF`, `.sreg pot0_k 12`); anything else
 * is an S.31 fraction, which must be in -1.0 <= v < 1.0 (IS v1.2 p.45 example `.creg r1 1.0` errors).
 */
/**
 * How the official assembler reads a .creg/.mreg/.sreg value (probes p03, p12, p16, e12, e13, e15, e16):
 * - a bare whole-number literal (`5`, `-1`, `0x10`) or a symbol holding a whole number from such
 *   literals is stored as raw bits;
 * - anything else (a decimal literal such as `0.5`, or any expression: `1/2`, `(7)`, `2*3`) is a
 *   fraction converted to S.31 as truncate(v * (2^31 - 1)), allowed from -1.0 to 1 - 2^-31;
 * - a negated hex literal (`-0x10`) is not accepted.
 */
type PresetForm = 'raw' | 'fraction' | 'unsupported';

function presetForm(ast: AsmAst, e: Expr): PresetForm {
  if (e.paren) return 'fraction';
  if (e.kind === 'number') return e.text.includes('.') ? 'fraction' : 'raw';
  if (e.kind === 'unary' && e.op === '-' && e.operand.kind === 'number' && !e.operand.paren) {
    if (/^0[xb]/i.test(e.operand.text)) return 'unsupported';
    return e.operand.text.includes('.') ? 'fraction' : 'raw';
  }
  // UNVERIFIED beyond `.equ k 5`: symbols follow the literals they are defined from.
  if (e.kind === 'ident') return hasDecimalLiteral(ast, e) ? 'fraction' : 'raw';
  return 'fraction';
}

/** Width of a .sreg target in the program header: POTn_K 5 bits, reload registers 16, others 32 (IS v1.2 pp.40-41). */
export function sregPresetBits(name: string): number {
  const n = name.toLowerCase();
  if (/^pot[0-5]_k$/.test(n)) return 5;
  if (SFR_BY_NAME.get(n)?.sregOnly) return 16;
  return 32;
}

/**
 * Is this preset value written as a decimal whole-number literal, directly, negated or through a chain of
 * `.equ` names? The official FXCoreCmdAsm 2026.1 stops with an unhandled Int32 overflow (no .hex) when such a
 * value is above 2147483647 in `.creg`, `.mreg` or `.sreg`, while hex/binary literals up to 0xFFFFFFFF are
 * accepted (test/maxtempo-official.test.ts).
 */
function isDecimalIntLiteral(ast: AsmAst, e: Expr, seen = new Set<string>()): boolean {
  if (e.paren) return false;
  if (e.kind === 'number') return !/^0[xb]/i.test(e.text) && !e.text.includes('.');
  if (e.kind === 'unary' && e.op === '-') return isDecimalIntLiteral(ast, e.operand, seen);
  if (e.kind === 'ident') {
    const key = e.name.toLowerCase();
    const sym = ast.symbols.get(key);
    if (sym?.kind !== 'equ' || !sym.expr || seen.has(key)) return false;
    seen.add(key);
    return isDecimalIntLiteral(ast, sym.expr, seen);
  }
  return false;
}

function formatPreset(p: PresetDirective): string {
  return String(p.value);
}

export function presetRaw(
  ast: AsmAst,
  p: PresetDirective,
): { raw: number; signed: number } | { message: string; detail: string } {
  const v = p.value as number;
  const form = presetForm(ast, p.expr);
  if (form === 'unsupported') {
    return {
      message:
        'A negative hex number cannot be used as a starting value. Write it as a positive hex number or a decimal number.',
      detail: 'FXCoreCmdAsm: "Unable to resolve preset value" for -0x... (probe e15_preset_neg_hex).',
    };
  }
  if (form === 'raw' && Number.isInteger(v)) {
    if (v < -(2 ** 31) || v > 2 ** 32 - 1) {
      return {
        message: `${v} does not fit in a 32-bit register.`,
        detail: 'Integer presets must be in -2^31 .. 2^32-1.',
      };
    }
    if (v > 2 ** 31 - 1 && isDecimalIntLiteral(ast, p.expr)) {
      return {
        message: `${v} is too big to write as a decimal number here. Write it in hex (0x${v.toString(16).toUpperCase()}).`,
        detail:
          'FXCoreCmdAsm 2026.1 stops with an Int32 overflow on a decimal preset above 2147483647; hex up to 0xFFFFFFFF is accepted.',
      };
    }
    return { raw: v >>> 0, signed: v };
  }
  const r = s31Bits(v);
  return r.ok ? { raw: r.bits, signed: r.bits | 0 } : r;
}

export function encodeProgram(ast: AsmAst): EncodeResult {
  const diagnostics: Diagnostic[] = [];
  const memory = allocateMemory(ast, diagnostics);
  const memByName = new Map(memory.map((m) => [m.name.toLowerCase(), m]));

  const resolver: Resolver = (name: string) => {
    const key = name.toLowerCase();
    const sym = ast.symbols.get(key);
    if (sym) {
      if (sym.kind === 'equ') return sym.value ?? { symbolic: true, names: [sym.name] };
      if (sym.kind === 'mem') {
        const m = memByName.get(key);
        return m ? m.base : { symbolic: true, names: [sym.name] };
      }
      if (sym.kind === 'label') return sym.value as number;
      return { symbolic: true, names: [sym.name] };
    }
    const reserved = reservedWordValue(key);
    if (reserved !== undefined) return reserved;
    return { symbolic: true, names: [name] };
  };

  // memref (#, !) values come from the allocation.
  const resolveExpr = (e: Expr): Expr => {
    if (e.kind === 'memref') {
      const m = memByName.get(e.name.toLowerCase());
      if (!m) return e;
      const value = e.suffix === '#' ? m.base + m.size : m.size;
      return { kind: 'number', value, text: String(value), span: e.span };
    }
    if (e.kind === 'unary') return { ...e, operand: resolveExpr(e.operand) };
    if (e.kind === 'binary') return { ...e, left: resolveExpr(e.left), right: resolveExpr(e.right) };
    if (e.kind === 'call') return { ...e, args: e.args.map(resolveExpr) };
    return e;
  };

  const numeric = (e: Expr, line: number, what: string): number | undefined => {
    const before = diagnostics.length;
    const v = evaluate(resolveExpr(e), resolver, diagnostics);
    if (diagnostics.length > before) return undefined;
    if (isSymbolic(v)) {
      diagnostics.push(
        err(
          'ASM_NOT_A_NUMBER',
          `${what} needs a number here, but "${v.names.join(', ')}" has no number value.`,
          `Expression refers to ${v.names.join(', ')}, which is a register or a name without a value (IS v1.2 pp.40-43 list the reserved words that have values).`,
          line,
        ),
      );
      return undefined;
    }
    return v;
  };

  const words: number[] = [];
  const listing: ListingEntry[] = [];
  const instructions = ast.statements.filter((s): s is InstructionStmt => s.kind === 'instruction');
  const limit = FXCORE_LIMITS.instructions.value;
  if (instructions.length > limit) {
    diagnostics.push(
      err(
        'ASM_PROGRAM_TOO_LONG',
        `This program has ${instructions.length} instructions, but a program can hold at most ${limit}.`,
        `Instruction RAM holds ${limit} instructions (IS v1.2 p.7).`,
        instructions[limit]?.span.line ?? 1,
      ),
    );
  }

  for (const ins of instructions) {
    const entry = lookupIsa(ins.mnemonic);
    const line = ins.span.line;
    if (!entry?.encoding) continue; // the parser already reported unknown mnemonics
    const spec = entry.encoding.operands;
    if (spec.length !== ins.operands.length) {
      diagnostics.push(
        err(
          'ASM_OPERAND_COUNT',
          `${ins.mnemonicText.toUpperCase()} needs ${spec.length} value(s) but this line has ${ins.operands.length}.`,
          `${entry.source}: ${ins.mnemonic} takes ${spec.map((s) => s.kind).join(', ') || 'no operands'}.`,
          line,
        ),
      );
      continue;
    }
    let r = 0;
    let m = 0;
    let ok = true;
    spec.forEach((op, i) => {
      const expr = ins.operands[i] as Expr;
      const bits = encodeOperand(op.kind, expr, ins, i);
      if (bits === undefined) {
        ok = false;
        return;
      }
      if (op.field === 'R') r = bits;
      else m = bits;
    });
    const word = ok ? ((entry.encoding.opcodeByte << 24) | ((r & 0xff) << 16) | (m & 0xffff)) >>> 0 : 0;
    listing.push({ line, pc: ins.index, word });
    words.push(word);
  }

  function encodeOperand(kind: OperandKind, e: Expr, ins: InstructionStmt, i: number): number | undefined {
    const line = ins.span.line;
    const M = ins.mnemonicText.toUpperCase();
    const regError = (want: string): undefined => {
      diagnostics.push(
        err(
          'ASM_OPERAND_TYPE',
          `Value ${i + 1} of ${M} must be ${want}.`,
          `Operand ${i + 1} of ${ins.mnemonic} is ${describe(e)}; expected ${want} (${lookupIsa(ins.mnemonic)?.source}).`,
          line,
        ),
      );
      return undefined;
    };
    switch (kind) {
      case 'creg':
      case 'cregna': {
        const name = physicalName(ast, e);
        const code = name === undefined ? undefined : cregCode(name);
        if (code === undefined) return regError('a core register (R0-R15, ACC32 or FLAGS)');
        if (kind === 'cregna' && code === 17) {
          diagnostics.push(
            err(
              'ASM_FLAGS_READ_ONLY',
              `${M} cannot write to FLAGS: FLAGS can only be read.`,
              `This operand is CREGNA: R0-R15 or ACC32 only (IS v1.2 p.11, p.40).`,
              line,
            ),
          );
          return undefined;
        }
        return code;
      }
      case 'mreg': {
        const name = physicalName(ast, e);
        if (name === undefined || !isMreg(name)) return regError('a memory register (MR0-MR127)');
        return Number(name.slice(2));
      }
      case 'sfr': {
        const name = physicalName(ast, e);
        const canonical = name === undefined ? undefined : (SFR_ALIASES.get(name)?.toLowerCase() ?? name);
        const info = canonical === undefined ? undefined : SFR_BY_NAME.get(canonical);
        if (!info) return regError('a special function register such as IN0, OUT0 or POT0_SMTH');
        if (info.number === null) {
          diagnostics.push(
            err(
              'ASM_SFR_HEADER_ONLY',
              `${info.name} can only be set with .sreg at the top of the program, not by an instruction.`,
              `${info.name} is a header-only configuration register with no SFR address (IS v1.2 p.41).`,
              line,
            ),
          );
          return undefined;
        }
        // Read/Write column of IS v1.2 pp.40-41, enforced by FXCoreCmdAsm ("wrong type of register";
        // probes p23_sfr_access, e23_write_ro, e24_read_wo).
        const writing = ins.mnemonic.toLowerCase() === 'cpy_sc';
        if (writing && info.access === 'R') {
          diagnostics.push(
            err(
              'ASM_SFR_READ_ONLY',
              `${info.name} can only be read, so ${M} cannot write to it. Use CPY_CS to copy it into a core register instead.`,
              `${info.name} is read-only (R in the IS v1.2 SFR table, pp.40-41).`,
              line,
            ),
          );
          return undefined;
        }
        if (!writing && info.access === 'W') {
          diagnostics.push(
            err(
              'ASM_SFR_WRITE_ONLY',
              `${info.name} can only be written, so ${M} cannot read from it. Keep your own copy of the value in a register if you need it again.`,
              `${info.name} is write-only (W in the IS v1.2 SFR table, pp.40-41).`,
              line,
            ),
          );
          return undefined;
        }
        return info.number;
      }
      case 'offset': {
        if (e.kind !== 'ident' || ast.symbols.get(e.name.toLowerCase())?.kind !== 'label') {
          return regError('a label to jump to');
        }
        const target = ast.symbols.get(e.name.toLowerCase())?.value as number;
        // Verified on golden listings: OFFSET = target - (pc + 1), e.g. JGEZ at 4 -> label at 6 encodes 1.
        const offset = target - ins.index - 1;
        if (offset < 0) {
          diagnostics.push(
            err(
              'ASM_BACKWARD_JUMP',
              `${M} can only jump forward, but "${e.name}" is not after this line.`,
              `FXCore jumps add a positive offset to the program counter; backward jumps are not allowed (IS v1.2 p.31).`,
              line,
            ),
          );
          return undefined;
        }
        if (offset > 0xfff) {
          diagnostics.push(
            err(
              'ASM_JUMP_TOO_FAR',
              `"${e.name}" is too far away for ${M}.`,
              `Offset ${offset} does not fit the 12-bit jump field (IS v1.2 p.31).`,
              line,
            ),
          );
          return undefined;
        }
        if (target >= instructions.length) {
          // Official FXCoreCmdAsm rejects this (probe e02_jump_past_end).
          diagnostics.push(
            err(
              'ASM_JUMP_PAST_END',
              `"${e.name}" is after the last instruction, so ${M} would jump past the end of the program. Put at least one instruction after the label.`,
              'PC + OFFSET must not exceed the address of the last instruction (IS v1.2 p.31; probe e02_jump_past_end).',
              line,
            ),
          );
          return undefined;
        }
        return offset;
      }
      default: {
        const v = numeric(e, line, M);
        if (v === undefined) return undefined;
        if (kind !== 's15' && kind !== 's7' && isBareDecimal(e) && !(v >= -1 && v <= FRACTION_MAX)) {
          // FXCoreCmdAsm range-checks a bare decimal literal as a fraction in every field, then
          // truncates it: `andi r0, 0.99` -> 0, `-1.0` -> 0xFFFF, `1.7` is an error, `(1.5)` and
          // `2.5*2` are fine (probes p31_decimal_literals, e01, e34, e35).
          diagnostics.push(
            err(
              'ASM_OPERAND_RANGE',
              `${String(v)} is not allowed for ${M}: this operand needs a whole number, such as ${Math.trunc(v)}.`,
              `A bare decimal literal must lie in -1.0 .. 1 - 2^-31 (it is then truncated); write a whole number instead (probe e01_int_fraction).`,
              line,
            ),
          );
          return undefined;
        }
        const r = convertNumeric(kind, v, ins.mnemonic);
        if (!r.ok) {
          diagnostics.push(err('ASM_OPERAND_RANGE', r.message, r.detail, line));
          return undefined;
        }
        return r.bits;
      }
    }
  }

  const presets: PresetValue[] = [];
  const presetLines = new Map<string, number>();
  for (const p of ast.presets) {
    // FXCoreCmdAsm: "Attempting to assign multiple preset values to the same register" (probes e20-e22).
    const key = (SFR_ALIASES.get(p.resolvedTarget) ?? p.resolvedTarget).toLowerCase();
    const first = presetLines.get(key);
    if (first !== undefined) {
      diagnostics.push(
        err(
          'ASM_PRESET_DUPLICATE',
          `${p.target.toUpperCase()} already gets a starting value on line ${first}. Give each register only one starting value.`,
          'A register may be preset only once (probes e20_dup_creg, e21_dup_mreg, e22_dup_sreg).',
          p.line,
        ),
      );
      continue;
    }
    presetLines.set(key, p.line);
    if (p.directive === 'sreg') {
      const canonical = SFR_ALIASES.get(p.resolvedTarget)?.toLowerCase() ?? p.resolvedTarget;
      if (SFR_ALIASES.has(p.resolvedTarget)) {
        // Official FXCoreCmdAsm rejects OFLORLD ("preset non-existant register", probe e00_oflorld).
        diagnostics.push(
          err(
            'ASM_SFR_SPELLING',
            `"${p.target}" is not a register name the assembler knows: write OFLRLD instead.`,
            'The datasheet (DS_V1 p.16) says OFLORLD; the assembler only accepts OFLRLD (IS v1.2 p.41; probe e00_oflorld).',
            p.line,
          ),
        );
        continue;
      }
      if (!isSregSettable(canonical)) {
        diagnostics.push(
          err(
            'ASM_SREG_NOT_SETTABLE',
            `"${p.target}" cannot be given a starting value with .sreg.`,
            `Only SFRs marked "Settable" in IS v1.2 pp.40-41 can be preset.`,
            p.line,
          ),
        );
        continue;
      }
    }
    if (p.directive === 'creg' && p.resolvedTarget === 'acc32') {
      diagnostics.push(
        err(
          'ASM_PRESET_TARGET',
          'ACC32 cannot be given a starting value; it always starts at 0.',
          'ACC32 is not settable by .creg (IS v1.2 p.40).',
          p.line,
        ),
      );
      continue;
    }
    if (p.value === undefined) continue; // parser already reported
    const raw = presetRaw(ast, p);
    if (!('raw' in raw)) {
      diagnostics.push(err('ASM_PRESET_RANGE', raw.message, raw.detail, p.line));
      continue;
    }
    const bits = p.directive === 'sreg' ? sregPresetBits(p.resolvedTarget) : 32;
    if (bits < 32 && (raw.signed < -(2 ** bits) || raw.signed > 2 ** bits - 1)) {
      diagnostics.push(
        err(
          'ASM_PRESET_WIDTH',
          `${p.target.toUpperCase()} only holds ${bits} bits, so ${formatPreset(p)} does not fit. Use a whole number from 0 to ${2 ** bits - 1}.`,
          `FXCoreCmdAsm accepts -2^${bits} .. 2^${bits}-1 for a ${bits}-bit register and stores the low ${bits} bits; fractions count as their S.31 value (probes p24-p30, e17-e19, e25, e26).`,
          p.line,
        ),
      );
      continue;
    }
    presets.push({ target: p.resolvedTarget, raw: raw.raw });
  }

  diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return { words: Uint32Array.from(words), listing, presets, memory, diagnostics };
}

/** A decimal literal written directly as the operand (`0.5`, `-1.0`), not inside parentheses. */
function isBareDecimal(e: Expr): boolean {
  if (e.paren) return false;
  if (e.kind === 'number') return e.text.includes('.');
  return e.kind === 'unary' && isBareDecimal(e.operand);
}

function describe(e: Expr): string {
  switch (e.kind) {
    case 'ident':
      return `"${e.name}"`;
    case 'number':
      return `the number ${e.text}`;
    default:
      return 'an expression';
  }
}
