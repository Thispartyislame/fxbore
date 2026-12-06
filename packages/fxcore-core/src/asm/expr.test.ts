import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '@fxstudio/contracts';
import { evaluate, formatExpr, parseExpr, TokenCursor } from './expr.ts';
import type { EvalValue } from './expr.ts';
import { lex } from './lexer.ts';

function parse(src: string) {
  return parseExpr(new TokenCursor(lex(src).tokens));
}
function ev(src: string, vars: Record<string, EvalValue> = {}): { v: EvalValue; d: Diagnostic[] } {
  const d: Diagnostic[] = [];
  const v = evaluate(parse(src), (n) => vars[n.toLowerCase()], d);
  return { v, d };
}

describe('expression parser (precedence from probes p17-p20)', () => {
  it.each([
    ['2^31 - 1', '((2 ^ 31) - 1)'],
    ['g*(h)^2', '(g * (h ^ 2))'],
    ['-2*a', '(-2 * a)'],
    ['-2^2', '(-2 ^ 2)'],
    ['1<<2|1', '(1 << (2 | 1))'],
    ['4|2&1', '((4 | 2) & 1)'],
    ['2|2+2', '(2 | (2 + 2))'],
    ['a>>16', '(a >> 16)'],
    ['a&0xffff', '(a & 0xffff)'],
    ['sw0|sw1', '(sw0 | sw1)'],
    ['lfo0|cos|neg', '((lfo0 | cos) | neg)'],
    ['tdel+2201', '(tdel + 2201)'],
    ['ap1#', 'ap1#'],
    ['delay!', 'delay!'],
    ['1/TAN(PI()*w0)', '(1 / tan((pi() * w0)))'],
    ['2^3^2', '((2 ^ 3) ^ 2)'],
    ['a+b<<c', '((a + b) << c)'],
    ['a<<b&c|d', '(a << ((b & c) | d))'],
  ])('%s', (src, expected) => {
    expect(formatExpr(parse(src))).toBe(expected);
  });
});

describe('expression evaluator', () => {
  it('does arithmetic in doubles with ^ as power', () => {
    expect(ev('(32767/2)/(2^31 - 1)').v).toBeCloseTo(32767 / 2 / (2 ** 31 - 1), 15);
    expect(ev('2^0.5').v).toBeCloseTo(Math.SQRT2, 15);
    expect(ev('-2^2').v).toBe(4);
  });

  it('applies bitwise operators to truncated integers (UNVERIFIED)', () => {
    expect(ev('0.490829 * (2^31-1) & 0xffff').v).toBe(Math.trunc(0.490829 * (2 ** 31 - 1)) & 0xffff);
    expect(ev('-1048576>>16').v).toBe(-16);
    expect(ev('(1499*2^32/32768)>>16').v).toBe(Math.trunc((1499 * 2 ** 32) / 32768 / 65536));
    expect(ev('1|2|8').v).toBe(11);
  });

  it('supports pi(), tan(), round()', () => {
    expect(ev('pi()').v).toBe(Math.PI);
    expect(ev('TAN(PI()/4)').v).toBeCloseTo(1, 12);
    expect(ev('round(2.5)').v).toBe(2);
    expect(ev('round(3.5)').v).toBe(4);
    expect(ev('round(-2.5)').v).toBe(-2);
    expect(ev('round(2.6)').v).toBe(3);
  });

  it('resolves names and propagates symbolic values', () => {
    expect(ev('fs/2', { fs: 48000 }).v).toBe(24000);
    expect(ev('a+1', { a: { symbolic: true, names: ['a'] } }).v).toEqual({ symbolic: true, names: ['a'] });
    expect(ev('d#+1').v).toEqual({ symbolic: true, names: ['d#'] });
  });

  it('reports undefined names, unknown functions, arity, division by zero', () => {
    expect(ev('nope').d.map((d) => d.code)).toEqual(['ASM_UNDEFINED_SYMBOL']);
    expect(ev('sqrt(2)').d.map((d) => d.code)).toEqual(['ASM_UNKNOWN_FUNCTION']);
    expect(ev('tan()').d.map((d) => d.code)).toEqual(['ASM_FUNCTION_ARITY']);
    expect(ev('1/0').d.map((d) => d.code)).toEqual(['ASM_DIV_ZERO']);
  });
});
