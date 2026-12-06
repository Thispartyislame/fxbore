/**
 * Parser for FXCore assembly source: statements, directives, symbol table, diagnostics.
 *
 * Syntax follows the official example programs. Things the examples do not pin down are
 * UNVERIFIED and listed in packages/fxcore-core/README.md:
 * - names (symbols, mnemonics, registers, functions) are case-insensitive;
 * - an optional comma between a directive's name and its value is accepted;
 * - a label is `name:` and may share its line with an instruction.
 *
 * This file never encodes anything; it produces a typed AST for a future encoder.
 */
import type { Diagnostic } from '@fxstudio/contracts';
import type {
  AsmAst,
  DirectiveName,
  DirectiveStmt,
  Expr,
  InstructionStmt,
  PresetDirective,
  Span,
  Statement,
  SymbolEntry,
} from './ast.ts';
import { evaluate, ExprSyntaxError, isSymbolic, parseExpr, referencedNames, TokenCursor } from './expr.ts';
import type { EvalValue, Resolver } from './expr.ts';
import { lex } from './lexer.ts';
import type { Token } from './lexer.ts';
import { isCoreRegister, isMreg, isPredefinedName, isSfr } from './names.ts';
import { lookupIsa } from '../isa/table.ts';
import { reservedWordValue } from '../isa/reserved.ts';

export interface ParseResult {
  ast: AsmAst;
  diagnostics: Diagnostic[];
}

const DIRECTIVES: readonly DirectiveName[] = ['rn', 'equ', 'mem', 'sreg', 'creg', 'mreg'];

function diag(
  severity: Diagnostic['severity'],
  code: string,
  message: string,
  detail: string,
  line: number,
): Diagnostic {
  return { severity, code, message, detail, line };
}

export function parseFxc(source: string): ParseResult {
  const { tokens, diagnostics } = lex(source);
  const statements: Statement[] = [];
  const symbols = new Map<string, SymbolEntry>();
  let instructionIndex = 0;

  const define = (entry: SymbolEntry): void => {
    const key = entry.name.toLowerCase();
    const prev = symbols.get(key);
    if (prev) {
      diagnostics.push(
        diag(
          'error',
          'ASM_DUPLICATE_SYMBOL',
          `The name "${entry.name}" is used twice. Each name can only mean one thing.`,
          `"${entry.name}" (${entry.kind}) was already defined as a ${prev.kind} on line ${prev.line}. Names are case-insensitive (UNVERIFIED).`,
          entry.line,
        ),
      );
      return;
    }
    symbols.set(key, entry);
  };

  // ---- Pass 1: split into lines and parse statements -------------------------------------
  const cur = new TokenCursor(tokens);
  while (cur.peek().kind !== 'eof') {
    const lineStartPos = cur.pos;
    try {
      parseLine();
    } catch (e) {
      if (!(e instanceof ExprSyntaxError)) throw e;
      diagnostics.push(
        diag(
          'error',
          'ASM_SYNTAX',
          `Line ${e.token.line} could not be read: ${e.message}.`,
          `Syntax error at column ${e.token.col}: ${e.message}.`,
          e.token.line,
        ),
      );
    }
    // Resynchronise at the end of the line.
    while (cur.peek().kind !== 'newline' && cur.peek().kind !== 'eof') cur.next();
    if (cur.peek().kind === 'newline') cur.next();
    if (cur.pos === lineStartPos) break; // safety: always progress
  }

  function expectEndOfLine(): void {
    const t = cur.peek();
    if (t.kind !== 'newline' && t.kind !== 'eof') {
      throw new ExprSyntaxError(`unexpected "${t.text}" at the end of the line`, t);
    }
  }

  function parseLine(): void {
    let t = cur.peek();
    if (t.kind === 'newline' || t.kind === 'eof') return;

    // Label: IDENT ':'
    if (t.kind === 'ident' && cur.peek(1).kind === 'colon') {
      cur.next();
      cur.next();
      const stmt: Statement = { kind: 'label', name: t.text, index: instructionIndex, span: sp(t) };
      statements.push(stmt);
      define({ kind: 'label', name: t.text, line: t.line, value: instructionIndex });
      t = cur.peek();
      if (t.kind === 'newline' || t.kind === 'eof') return;
    }

    if (t.kind === 'directive') {
      parseDirective(cur.next());
      return;
    }
    if (t.kind === 'ident') {
      parseInstruction(cur.next());
      return;
    }
    throw new ExprSyntaxError(`expected an instruction, a label or a directive, not "${t.text}"`, t);
  }

  function parseDirective(dt: Token): void {
    const name = dt.text.slice(1).toLowerCase() as DirectiveName;
    if (!DIRECTIVES.includes(name)) {
      diagnostics.push(
        diag(
          'error',
          'ASM_UNKNOWN_DIRECTIVE',
          `"${dt.text}" is not a directive the assembler knows.`,
          `Known directives: ${DIRECTIVES.map((d) => '.' + d).join(', ')} (from the official examples; full list UNVERIFIED).`,
          dt.line,
        ),
      );
      return;
    }
    const nameTok = cur.peek();
    if (nameTok.kind !== 'ident') {
      throw new ExprSyntaxError(`${dt.text} needs a name first`, nameTok);
    }
    cur.next();
    if (cur.peek().kind === 'comma') cur.next(); // UNVERIFIED leniency
    const stmt: DirectiveStmt = {
      kind: 'directive',
      directive: name,
      name: nameTok.text,
      nameSpan: sp(nameTok),
      span: sp(dt),
    };
    if (name === 'rn') {
      const target = cur.peek();
      if (target.kind !== 'ident')
        throw new ExprSyntaxError('.rn needs a register name after the alias', target);
      cur.next();
      stmt.target = target.text;
    } else {
      stmt.value = parseExpr(cur);
    }
    expectEndOfLine();
    statements.push(stmt);

    if (name === 'rn') define({ kind: 'rn', name: stmt.name, line: dt.line, target: stmt.target ?? '' });
    else if (name === 'equ')
      define({ kind: 'equ', name: stmt.name, line: dt.line, expr: stmt.value as Expr });
    else if (name === 'mem')
      define({ kind: 'mem', name: stmt.name, line: dt.line, expr: stmt.value as Expr });
  }

  function parseInstruction(mt: Token): void {
    const operands: Expr[] = [];
    if (cur.peek().kind !== 'newline' && cur.peek().kind !== 'eof') {
      operands.push(parseExpr(cur));
      while (cur.peek().kind === 'comma') {
        cur.next();
        operands.push(parseExpr(cur));
      }
    }
    expectEndOfLine();
    const stmt: InstructionStmt = {
      kind: 'instruction',
      mnemonic: mt.text.toLowerCase(),
      mnemonicText: mt.text,
      operands,
      index: instructionIndex++,
      span: sp(mt),
    };
    statements.push(stmt);
  }

  // ---- Pass 2: resolve symbols, evaluate directive values, check instructions ------------
  const equState = new Map<string, 'busy' | EvalValue>();

  const resolver: Resolver = (name, span) => {
    const key = name.toLowerCase();
    const sym = symbols.get(key);
    if (sym) {
      if (sym.kind === 'equ') return evalEqu(sym, span);
      // Registers, memory addresses and labels have no numeric value we can know yet.
      return { symbolic: true, names: [sym.name] };
    }
    const reserved = reservedWordValue(key);
    if (reserved !== undefined) return reserved;
    if (isPredefinedName(key)) return { symbolic: true, names: [name] };
    return undefined;
  };

  function evalEqu(sym: SymbolEntry, span: Span): EvalValue {
    const key = sym.name.toLowerCase();
    const state = equState.get(key);
    if (state === 'busy') {
      diagnostics.push(
        diag(
          'error',
          'ASM_CIRCULAR_EQU',
          `"${sym.name}" is defined in terms of itself.`,
          `.equ ${sym.name} (line ${sym.line}) depends on its own value, directly or through other .equ names (seen at line ${span.line}).`,
          span.line,
        ),
      );
      return { symbolic: true, names: [] };
    }
    if (state !== undefined) return state;
    equState.set(key, 'busy');
    const v = evaluate(sym.expr as Expr, resolver, diagnostics);
    equState.set(key, v);
    if (typeof v === 'number') sym.value = v;
    return v;
  }

  for (const sym of symbols.values()) {
    if (sym.kind === 'equ') evalEqu(sym, { line: sym.line, col: 1 });
    if (sym.kind === 'rn') checkRnTarget(sym);
  }

  function checkRnTarget(sym: SymbolEntry): void {
    const target = sym.target ?? '';
    if (!isCoreRegister(target) && !isMreg(target)) {
      diagnostics.push(
        diag(
          'warning',
          'ASM_RN_TARGET',
          `"${target}" does not look like a register, so the nickname "${sym.name}" may not work.`,
          `.rn targets seen in the official examples are r0..r15 and mr0..mr127 (UNVERIFIED register set).`,
          sym.line,
        ),
      );
    }
  }

  const presets: PresetDirective[] = [];

  for (const stmt of statements) {
    if (stmt.kind === 'directive') checkDirective(stmt);
    else if (stmt.kind === 'instruction') checkInstruction(stmt);
  }

  function checkDirective(stmt: DirectiveStmt): void {
    if (stmt.directive === 'mem') {
      const sym = symbols.get(stmt.name.toLowerCase());
      const v = evaluate(stmt.value as Expr, resolver, diagnostics);
      if (isSymbolic(v)) {
        if (v.names.length) {
          diagnostics.push(
            diag(
              'error',
              'ASM_MEM_SIZE_NOT_CONSTANT',
              `The size of delay memory "${stmt.name}" must be a plain number.`,
              `.mem size refers to ${v.names.join(', ')}, which has no numeric value at assembly time.`,
              stmt.span.line,
            ),
          );
        }
      } else if (!Number.isInteger(v) || v < 0) {
        // Size 0 is accepted by FXCoreCmdAsm and reserves one word (probe p33_mem_zero); negative sizes are
        // rejected (probe e40_mem_negative). Fractional sizes are accepted by FXCoreCmdAsm but their rounding
        // is UNVERIFIED (2.7 behaves as 3, 0.5 as 0), so we still refuse them.
        diagnostics.push(
          diag(
            'error',
            'ASM_MEM_SIZE',
            `The size of delay memory "${stmt.name}" must be a whole number, 0 or more.`,
            `.mem ${stmt.name} evaluates to ${v}.`,
            stmt.span.line,
          ),
        );
      } else if (sym?.kind === 'mem' && sym.line === stmt.span.line) {
        sym.value = v;
      }
      return;
    }
    if (stmt.directive === 'sreg' || stmt.directive === 'creg' || stmt.directive === 'mreg') {
      checkPreset(stmt);
    }
  }

  function checkPreset(stmt: DirectiveStmt): void {
    const dir = stmt.directive as 'sreg' | 'creg' | 'mreg';
    const alias = symbols.get(stmt.name.toLowerCase());
    const resolved = (alias?.kind === 'rn' ? (alias.target ?? '') : stmt.name).toLowerCase();
    const ok =
      dir === 'creg' ? isCoreRegister(resolved) : dir === 'mreg' ? isMreg(resolved) : isSfr(resolved);
    if (!ok) {
      const want =
        dir === 'creg'
          ? 'a core register (r0..r15)'
          : dir === 'mreg'
            ? 'an MREG (mr0..mr127)'
            : 'a special-function register';
      diagnostics.push(
        diag(
          'warning',
          'ASM_PRESET_TARGET',
          `.${dir} sets a starting value for ${want}, but "${stmt.name}" does not look like one.`,
          `"${stmt.name}" resolves to "${resolved}". Register names are taken from the official examples (UNVERIFIED).`,
          stmt.span.line,
        ),
      );
    }
    const expr = stmt.value as Expr;
    const v = evaluate(expr, resolver, diagnostics);
    const preset: PresetDirective = {
      directive: dir,
      target: stmt.name,
      resolvedTarget: resolved,
      expr,
      line: stmt.span.line,
    };
    if (typeof v === 'number') preset.value = v;
    else if (v.names.length) {
      diagnostics.push(
        diag(
          'error',
          'ASM_PRESET_NOT_CONSTANT',
          `The starting value for "${stmt.name}" must be a number the assembler can work out.`,
          `.${dir} value refers to ${v.names.join(', ')}, which has no numeric value at assembly time.`,
          stmt.span.line,
        ),
      );
    }
    presets.push(preset);
  }

  function checkInstruction(stmt: InstructionStmt): void {
    const line = stmt.span.line;
    const isa = lookupIsa(stmt.mnemonic);
    if (!isa) {
      diagnostics.push(
        diag(
          'error',
          'ASM_UNKNOWN_MNEMONIC',
          `"${stmt.mnemonicText}" is not an FXCore instruction we know.`,
          `Mnemonic "${stmt.mnemonic}" is not in the ISA table. The table only lists mnemonics seen in the official examples until the programmer's manual arrives.`,
          line,
        ),
      );
    } else if (isa.operands.length !== stmt.operands.length) {
      diagnostics.push(
        diag(
          'warning',
          'ASM_OPERAND_COUNT',
          `"${stmt.mnemonicText}" usually takes ${isa.operands.length} value(s), but this line has ${stmt.operands.length}.`,
          `Expected arity ${isa.operands.length} is observed from the official examples (UNVERIFIED).`,
          line,
        ),
      );
    }
    for (const op of stmt.operands) {
      for (const ref of referencedNames(op)) {
        const key = ref.name.toLowerCase();
        const sym = symbols.get(key);
        if (ref.mem) {
          if (!sym || sym.kind !== 'mem') {
            diagnostics.push(
              diag(
                'error',
                'ASM_NOT_MEMORY',
                `"${ref.name}" is not a delay memory block, so it cannot be used with "#" or "!".`,
                `Define it with ".mem ${ref.name} <size>" first.`,
                ref.span.line,
              ),
            );
          }
          continue;
        }
        if (sym || isPredefinedName(key)) continue;
        diagnostics.push(
          diag(
            'warning',
            'ASM_UNKNOWN_SYMBOL',
            `"${ref.name}" has not been defined, and it is not a register name we recognise.`,
            `Unknown name "${ref.name}". Define it with .equ, .rn, .mem or a label, or check the spelling. Our list of built-in names is incomplete until the datasheet arrives (UNVERIFIED).`,
            ref.span.line,
          ),
        );
      }
      // Evaluate for arithmetic errors (division by zero etc.); unknown names already reported.
      const quiet: Resolver = (name, span) => resolver(name, span) ?? { symbolic: true, names: [name] };
      evaluate(op, quiet, diagnostics);
    }
  }

  // Report in source order (stable for equal lines).
  diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return {
    ast: { statements, symbols, presets, instructionCount: instructionIndex },
    diagnostics,
  };
}

function sp(t: Token): Span {
  return { line: t.line, col: t.col };
}
