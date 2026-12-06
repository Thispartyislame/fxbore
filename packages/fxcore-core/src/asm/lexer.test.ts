import { describe, expect, it } from 'vitest';
import { lex } from './lexer.ts';

const kinds = (src: string) => lex(src).tokens.map((t) => `${t.kind}:${t.text}`);

describe('lexer', () => {
  it('skips ; // and /* */ comments, keeping line numbers', () => {
    const { tokens, diagnostics } = lex('a ; c1\nb // c2\n/* x\ny */ c');
    expect(diagnostics).toEqual([]);
    const idents = tokens.filter((t) => t.kind === 'ident');
    expect(idents.map((t) => [t.text, t.line])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 4],
    ]);
  });

  it('reads decimal, leading-dot, hex and binary numbers', () => {
    const nums = lex('12 0.5 .2 0x7FFF 0XFFFF 0b101').tokens.filter((t) => t.kind === 'number');
    expect(nums.map((t) => t.value)).toEqual([12, 0.5, 0.2, 0x7fff, 0xffff, 5]);
  });

  it('rejects exponent notation like the official assembler (probe e07_exponent)', () => {
    expect(lex('2.5e-1').diagnostics.map((d) => d.code)).toEqual(['ASM_BAD_NUMBER']);
  });

  it('recognises directives, labels and operators', () => {
    expect(kinds('.rn x r0\nlbl: jmp lbl\nwrdld t, a>>16|b<<2&c^2 - d# + e!')).toEqual([
      'directive:.rn',
      'ident:x',
      'ident:r0',
      'newline:\n',
      'ident:lbl',
      'colon::',
      'ident:jmp',
      'ident:lbl',
      'newline:\n',
      'ident:wrdld',
      'ident:t',
      'comma:,',
      'ident:a',
      'op:>>',
      'number:16',
      'op:|',
      'ident:b',
      'op:<<',
      'number:2',
      'op:&',
      'ident:c',
      'op:^',
      'number:2',
      'op:-',
      'ident:d',
      'op:#',
      'op:+',
      'ident:e',
      'op:!',
      'newline:\n',
      'eof:',
    ]);
  });

  it('handles CRLF line endings', () => {
    const { tokens } = lex('a\r\nb\r\n');
    expect(tokens.filter((t) => t.kind === 'ident').map((t) => t.line)).toEqual([1, 2]);
  });

  it('reports unterminated block comments, bad numbers and stray characters', () => {
    expect(lex('/* never closed').diagnostics.map((d) => d.code)).toEqual(['ASM_UNTERMINATED_COMMENT']);
    expect(lex('12abc').diagnostics.map((d) => d.code)).toEqual(['ASM_BAD_NUMBER']);
    const d = lex('a @ b').diagnostics;
    expect(d.map((x) => x.code)).toEqual(['ASM_UNEXPECTED_CHAR']);
    expect(d[0]?.message).toContain('@');
  });
});
