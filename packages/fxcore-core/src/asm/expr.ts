/**
 * Expression parser and evaluator for FXCore assembly operands and directive values.
 *
 * Operators are exactly those used in the official examples. Precedence and
 * associativity are UNVERIFIED (no assembler guide yet); this table is our best reading
 * of the examples, from loosest to tightest:
 *
 *   |            bitwise OR                  (e.g. `sw0|sw1`, `lfo0|sin|neg`)
 *   &            bitwise AND                 (e.g. `a0h&0xffff`)
 *   << >>        shifts                      (e.g. `a0h>>16`)
 *   + -          add, subtract               (e.g. `2^31 - 1`, `tdel+2201`)
 *   * /          multiply, divide
 *   unary - +    negate                      (e.g. `-thresh`)
 *   ^            power, right-associative    (e.g. `2^31`, `(hpdw0)^2`; `^` is NOT xor in the examples)
 *   postfix # !  delay-memory markers        (e.g. `ap1#`, `delay!`)
 *   primary      number, name, f(args), ( expr )
 *
 * IS v1.2 p.52 lists the operators (+ - * / ^ << >> | & and parentheses), says << and >> are
 * arithmetic shifts and ^ is power, but gives no precedence table: the order above is UNVERIFIED.
 * Arithmetic is IEEE double. Bitwise operators and shifts truncate toward zero to an integer and
 * work on unbounded integers (BigInt), so >> is arithmetic; whether the assembler wraps to 32 or
 * 64 bits is UNVERIFIED.
 */
import type { Diagnostic } from '@fxstudio/contracts';
import type { BinaryOp, Expr, Span } from './ast.ts';
import type { Token } from './lexer.ts';

export class TokenCursor {
  pos = 0;
  constructor(readonly tokens: readonly Token[]) {}
  peek(offset = 0): Token {
    const t = this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
    if (!t) throw new Error('TokenCursor: empty token stream');
    return t;
  }
  next(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }
  isOp(text: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.kind === 'op' && t.text === text;
  }
}

export class ExprSyntaxError extends Error {
  constructor(
    message: string,
    readonly token: Token,
  ) {
    super(message);
  }
}

const span = (t: Token): Span => ({ line: t.line, col: t.col });

const BINARY_LEVELS: readonly (readonly BinaryOp[])[] = [['|'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/']];

/** Parse one expression. Throws ExprSyntaxError on malformed input. */
export function parseExpr(cur: TokenCursor): Expr {
  return parseLevel(cur, 0);
}

function parseLevel(cur: TokenCursor, level: number): Expr {
  const ops = BINARY_LEVELS[level];
  if (!ops) return parseUnary(cur);
  let left = parseLevel(cur, level + 1);
  for (;;) {
    const t = cur.peek();
    if (t.kind !== 'op' || !(ops as readonly string[]).includes(t.text)) return left;
    cur.next();
    const right = parseLevel(cur, level + 1);
    left = { kind: 'binary', op: t.text as BinaryOp, left, right, span: left.span };
  }
}

function parseUnary(cur: TokenCursor): Expr {
  const t = cur.peek();
  if (t.kind === 'op' && (t.text === '-' || t.text === '+')) {
    cur.next();
    return { kind: 'unary', op: t.text, operand: parseUnary(cur), span: span(t) };
  }
  return parsePower(cur);
}

function parsePower(cur: TokenCursor): Expr {
  const base = parsePostfix(cur);
  if (cur.isOp('^')) {
    cur.next();
    // Right-associative; the exponent may carry a sign (`2^-1`).
    const exponent = parseUnary(cur);
    return { kind: 'binary', op: '^', left: base, right: exponent, span: base.span };
  }
  return base;
}

function parsePostfix(cur: TokenCursor): Expr {
  const prim = parsePrimary(cur);
  if (prim.kind === 'ident' && (cur.isOp('#') || cur.isOp('!'))) {
    const suffix = cur.next().text as '#' | '!';
    return { kind: 'memref', name: prim.name, suffix, span: prim.span };
  }
  return prim;
}

/** Consume the next token unless it ends the line (so error recovery keeps the newline). */
function take(cur: TokenCursor): Token {
  const t = cur.peek();
  if (t.kind !== 'newline' && t.kind !== 'eof') cur.next();
  return t;
}

function parsePrimary(cur: TokenCursor): Expr {
  const t = take(cur);
  if (t.kind === 'number') {
    return { kind: 'number', value: t.value ?? NaN, text: t.text, span: span(t) };
  }
  if (t.kind === 'ident') {
    if (cur.peek().kind === 'lparen') {
      cur.next();
      const args: Expr[] = [];
      if (cur.peek().kind !== 'rparen') {
        args.push(parseExpr(cur));
        while (cur.peek().kind === 'comma') {
          cur.next();
          args.push(parseExpr(cur));
        }
      }
      const close = take(cur);
      if (close.kind !== 'rparen')
        throw new ExprSyntaxError(`expected ")" after arguments of ${t.text}(`, close);
      return { kind: 'call', fn: t.text.toLowerCase(), args, span: span(t) };
    }
    return { kind: 'ident', name: t.text, span: span(t) };
  }
  if (t.kind === 'lparen') {
    const inner = parseExpr(cur);
    const close = take(cur);
    if (close.kind !== 'rparen') throw new ExprSyntaxError('expected ")"', close);
    return { ...inner, paren: true };
  }
  throw new ExprSyntaxError(
    t.kind === 'newline' || t.kind === 'eof'
      ? 'expected a value but the line ended'
      : `unexpected "${t.text}"`,
    t,
  );
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** A value that cannot be reduced to a number (refers to a register, memory address, flag, label...). */
export interface Symbolic {
  symbolic: true;
  /** Names that blocked evaluation, in first-seen order. */
  names: string[];
}
export type EvalValue = number | Symbolic;

export const isSymbolic = (v: EvalValue): v is Symbolic => typeof v !== 'number';

/**
 * Resolves an identifier. Return a number, a Symbolic (known name without a numeric value), or
 * `undefined` for an unknown name (reported as ASM_UNDEFINED_SYMBOL by the evaluator).
 */
export type Resolver = (name: string, span: Span) => EvalValue | undefined;

/** Equation-solver functions listed in IS v1.2 p.52. */
export const EXPR_FUNCTIONS: Readonly<Record<string, { arity: number; fn: (...a: number[]) => number }>> = {
  pi: { arity: 0, fn: () => Math.PI },
  sin: { arity: 1, fn: (x) => Math.sin(x) },
  cos: { arity: 1, fn: (x) => Math.cos(x) },
  tan: { arity: 1, fn: (x) => Math.tan(x) },
  ln: { arity: 1, fn: (x) => Math.log(x) },
  exp: { arity: 1, fn: (x) => Math.exp(x) },
  log10: { arity: 1, fn: (x) => Math.log10(x) },
  log2: { arity: 1, fn: (x) => Math.log2(x) },
  floor: { arity: 1, fn: (x) => Math.floor(x) },
  ceiling: { arity: 1, fn: (x) => Math.ceil(x) },
  // "math rounding rules": we round halves away from zero. UNVERIFIED tie-breaking.
  round: { arity: 1, fn: (x) => Math.sign(x) * Math.round(Math.abs(x)) },
  truncate: { arity: 1, fn: (x) => Math.trunc(x) },
  abs: { arity: 1, fn: (x) => Math.abs(x) },
  fact: {
    arity: 1,
    fn: (x) => {
      if (!Number.isInteger(x) || x < 0) return NaN;
      let r = 1;
      for (let i = 2; i <= x; i++) r *= i;
      return r;
    },
  },
};

function toInt(x: number): bigint {
  return BigInt(Math.trunc(x));
}

function merge(a: EvalValue, b: EvalValue): Symbolic {
  const names: string[] = [];
  for (const v of [a, b]) if (isSymbolic(v)) for (const n of v.names) if (!names.includes(n)) names.push(n);
  return { symbolic: true, names };
}

export function evaluate(expr: Expr, resolve: Resolver, diagnostics: Diagnostic[]): EvalValue {
  const err = (code: string, message: string, detail: string, s: Span): Symbolic => {
    diagnostics.push({ severity: 'error', code, message, detail, line: s.line });
    return { symbolic: true, names: [] };
  };

  const ev = (e: Expr): EvalValue => {
    switch (e.kind) {
      case 'number':
        return e.value;
      case 'ident': {
        const v = resolve(e.name, e.span);
        if (v === undefined) {
          return err(
            'ASM_UNDEFINED_SYMBOL',
            `"${e.name}" has not been defined.`,
            `Unknown name "${e.name}" in an expression. Define it with .equ, .rn or .mem, or check the spelling.`,
            e.span,
          );
        }
        return v;
      }
      case 'memref':
        // UNVERIFIED: address/length of delay memory depends on the assembler's memory layout.
        return { symbolic: true, names: [`${e.name}${e.suffix}`] };
      case 'unary': {
        const v = ev(e.operand);
        if (isSymbolic(v)) return v;
        return e.op === '-' ? -v : v;
      }
      case 'call': {
        const f = EXPR_FUNCTIONS[e.fn];
        if (!f) {
          return err(
            'ASM_UNKNOWN_FUNCTION',
            `"${e.fn}()" is not a function the assembler knows.`,
            `Known functions: ${Object.keys(EXPR_FUNCTIONS).join(', ')} (taken from the official examples; the full list is UNVERIFIED).`,
            e.span,
          );
        }
        if (e.args.length !== f.arity) {
          return err(
            'ASM_FUNCTION_ARITY',
            `"${e.fn}()" needs ${f.arity} value(s) but got ${e.args.length}.`,
            `Function ${e.fn} takes ${f.arity} argument(s).`,
            e.span,
          );
        }
        const args = e.args.map(ev);
        const sym = args.find(isSymbolic);
        if (sym) return sym;
        return f.fn(...(args as number[]));
      }
      case 'binary': {
        const l = ev(e.left);
        const r = ev(e.right);
        if (isSymbolic(l) || isSymbolic(r)) return merge(l, r);
        switch (e.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            if (r === 0) {
              return err(
                'ASM_DIV_ZERO',
                'This calculation divides by zero.',
                'The right-hand side of "/" evaluates to 0.',
                e.span,
              );
            }
            return l / r;
          case '^':
            return Math.pow(l, r);
          case '&':
            return Number(toInt(l) & toInt(r));
          case '|':
            return Number(toInt(l) | toInt(r));
          case '<<':
            return Number(toInt(l) << toInt(r));
          case '>>':
            return Number(toInt(l) >> toInt(r));
        }
      }
    }
  };

  const result = ev(expr);
  if (typeof result === 'number' && !Number.isFinite(result)) {
    return err(
      'ASM_NOT_FINITE',
      'This calculation does not give a usable number.',
      `The expression evaluates to ${String(result)}.`,
      expr.span,
    );
  }
  return result;
}

/** Collect every identifier name referenced by an expression (not function names). */
export function referencedNames(expr: Expr, out: { name: string; span: Span; mem: boolean }[] = []) {
  switch (expr.kind) {
    case 'ident':
      out.push({ name: expr.name, span: expr.span, mem: false });
      break;
    case 'memref':
      out.push({ name: expr.name, span: expr.span, mem: true });
      break;
    case 'unary':
      referencedNames(expr.operand, out);
      break;
    case 'binary':
      referencedNames(expr.left, out);
      referencedNames(expr.right, out);
      break;
    case 'call':
      for (const a of expr.args) referencedNames(a, out);
      break;
    case 'number':
      break;
  }
  return out;
}

/** Print an expression back as source text (fully parenthesised binary ops). */
export function formatExpr(e: Expr): string {
  switch (e.kind) {
    case 'number':
      return e.text;
    case 'ident':
      return e.name;
    case 'memref':
      return `${e.name}${e.suffix}`;
    case 'unary':
      return `${e.op}${formatExpr(e.operand)}`;
    case 'call':
      return `${e.fn}(${e.args.map(formatExpr).join(', ')})`;
    case 'binary':
      return `(${formatExpr(e.left)} ${e.op} ${formatExpr(e.right)})`;
  }
}
