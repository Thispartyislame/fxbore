/**
 * Lexer for FXCore assembly source (`.fxc`).
 *
 * The token set is derived from the syntax used in the official example programs
 * (ftxnoize/FXCore `Complete_FXC/`). The assembler user guide is not yet available,
 * so anything beyond what the examples show is marked UNVERIFIED.
 *
 * - Comments: `;` and `//` to end of line, and block comments (`/*` to `*` + `/`, may span lines).
 * - Numbers: decimal integers, decimals (`0.5`, `.2`), hex (`0x7FFF`, `0XFFFF`).
 *   Binary (`0b1010`) and exponent notation (`1e-3`) are accepted but UNVERIFIED
 *   (not seen in the examples).
 * - Directives: a `.` immediately followed by a letter, e.g. `.rn`, `.EQU`.
 * - Operators seen in the examples: `+ - * / ^ & | << >> ( ) , :` and the
 *   postfix delay-memory markers `#` and `!`.
 */
import type { Diagnostic } from '@fxstudio/contracts';

export type TokenKind =
  'ident' | 'number' | 'directive' | 'op' | 'comma' | 'colon' | 'lparen' | 'rparen' | 'newline' | 'eof';

export interface Token {
  kind: TokenKind;
  /** Exact source text. For directives, includes the leading dot. */
  text: string;
  /** Numeric value for `number` tokens. */
  value?: number;
  /** 1-based line and column. */
  line: number;
  col: number;
}

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

const OPERATORS = ['<<', '>>', '+', '-', '*', '/', '^', '&', '|', '#', '!'] as const;

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}
function isIdentStart(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
}
function isIdentPart(c: string): boolean {
  return isIdentStart(c) || isDigit(c);
}
function isHexDigit(c: string): boolean {
  return isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

export function lex(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const at = (k: number): string => (k < n ? source.charAt(k) : '');

  const push = (kind: TokenKind, text: string, start: number, value?: number): void => {
    const tok: Token = { kind, text, line, col: start - lineStart + 1 };
    if (value !== undefined) tok.value = value;
    tokens.push(tok);
  };

  while (i < n) {
    const c = at(i);

    if (c === '\r' || c === ' ' || c === '\t' || c === '\f' || c === '\v' || c === '﻿') {
      i++;
      continue;
    }
    if (c === '\n') {
      push('newline', '\n', i);
      i++;
      line++;
      lineStart = i;
      continue;
    }
    // Line comments.
    if (c === ';' || (c === '/' && at(i + 1) === '/')) {
      while (i < n && at(i) !== '\n') i++;
      continue;
    }
    // Block comments. Newlines inside are emitted so line numbers stay right.
    if (c === '/' && at(i + 1) === '*') {
      const startLine = line;
      const startCol = i - lineStart + 1;
      i += 2;
      let closed = false;
      while (i < n) {
        if (at(i) === '*' && at(i + 1) === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (at(i) === '\n') {
          push('newline', '\n', i);
          line++;
          lineStart = i + 1;
        }
        i++;
      }
      if (!closed) {
        diagnostics.push({
          severity: 'error',
          code: 'ASM_UNTERMINATED_COMMENT',
          message: 'A comment that starts with /* is never closed with */.',
          detail: `Block comment opened at line ${startLine}, column ${startCol} runs to the end of the file.`,
          line: startLine,
        });
      }
      continue;
    }
    // Directive: '.' followed by a letter.
    if (c === '.' && isIdentStart(at(i + 1))) {
      const start = i;
      i++;
      while (i < n && isIdentPart(at(i))) i++;
      push('directive', source.slice(start, i), start);
      continue;
    }
    // Numbers.
    if (isDigit(c) || (c === '.' && isDigit(at(i + 1)))) {
      const start = i;
      let value: number;
      const p = at(i + 1);
      if (c === '0' && (p === 'x' || p === 'X') && isHexDigit(at(i + 2))) {
        i += 2;
        while (i < n && isHexDigit(at(i))) i++;
        value = parseInt(source.slice(start + 2, i), 16);
      } else if (c === '0' && (p === 'b' || p === 'B') && (at(i + 2) === '0' || at(i + 2) === '1')) {
        // UNVERIFIED: binary literals are not used in the official examples.
        i += 2;
        while (i < n && (at(i) === '0' || at(i) === '1')) i++;
        value = parseInt(source.slice(start + 2, i), 2);
      } else {
        while (i < n && isDigit(at(i))) i++;
        if (at(i) === '.') {
          i++;
          while (i < n && isDigit(at(i))) i++;
        }
        // UNVERIFIED: exponent notation is not used in the official examples.
        const e1 = at(i + 1);
        if (
          (at(i) === 'e' || at(i) === 'E') &&
          (isDigit(e1) || ((e1 === '-' || e1 === '+') && isDigit(at(i + 2))))
        ) {
          i += 2;
          while (i < n && isDigit(at(i))) i++;
        }
        value = Number(source.slice(start, i));
      }
      if (isIdentPart(at(i))) {
        while (i < n && isIdentPart(at(i))) i++;
        diagnostics.push({
          severity: 'error',
          code: 'ASM_BAD_NUMBER',
          message: `"${source.slice(start, i)}" is not a valid number.`,
          detail: 'Numbers are decimal (12, 0.5, .25) or hex (0x7FFF). A name may not start with a digit.',
          line,
        });
        continue;
      }
      push('number', source.slice(start, i), start, value);
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(at(i))) i++;
      push('ident', source.slice(start, i), start);
      continue;
    }
    if (c === ',' || c === ':' || c === '(' || c === ')') {
      const kind: TokenKind = c === ',' ? 'comma' : c === ':' ? 'colon' : c === '(' ? 'lparen' : 'rparen';
      push(kind, c, i);
      i++;
      continue;
    }
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (op) {
      push('op', op, i);
      i += op.length;
      continue;
    }
    diagnostics.push({
      severity: 'error',
      code: 'ASM_UNEXPECTED_CHAR',
      message: `The character "${c}" is not allowed here.`,
      detail: `Unexpected character U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} at line ${line}, column ${i - lineStart + 1}.`,
      line,
    });
    i++;
  }
  push('newline', '\n', i);
  push('eof', '', i);
  return { tokens, diagnostics };
}
