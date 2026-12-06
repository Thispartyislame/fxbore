import { describe, expect, it } from 'vitest';
import { encodeProgram } from './encoder.ts';
import { parseFxc } from './parser.ts';

function enc(src: string) {
  const parsed = parseFxc(src);
  const r = encodeProgram(parsed.ast);
  const diags = [...parsed.diagnostics, ...r.diagnostics];
  return {
    ...r,
    hexWords: Array.from(r.words, (w) => w.toString(16).padStart(8, '0')),
    errors: diags.filter((d) => d.severity === 'error').map((d) => d.code),
    warnings: diags.filter((d) => d.severity === 'warning').map((d) => d.code),
  };
}

describe('encoder', () => {
  it('encodes S.15 and S.7 like the official assembler (golden + probe p02)', () => {
    expect(enc('multri r0, -1.0\nmultri r0, 0.25\nmultri r0, 0.8\napa -0.6, 3').hexWords).toEqual([
      '32008000',
      '32001fff',
      '32006666',
      'c0b30003',
    ]);
  });

  it('accepts fractions up to 1 - 2^-31 and rejects 1.0', () => {
    expect(enc('multri r0, 0.9999999995').hexWords).toEqual(['32007fff']);
    expect(enc('multri r0, 1.0').errors).toEqual(['ASM_OPERAND_RANGE']);
    expect(enc('macri r0, -1.0001').errors).toEqual(['ASM_OPERAND_RANGE']);
  });

  it('rejects decimal literals in integer fields but truncates computed values', () => {
    expect(enc('andi r0, 1.7').errors).toEqual(['ASM_OPERAND_RANGE']);
    expect(enc('wrdld r0, 7/2\nwrdld r1, -7/2\nwrdld r2, 0.1*32767').hexWords).toEqual([
      '96000003',
      '9601fffd',
      '96020ccc',
    ]);
    expect(enc('ori r0, 65536').errors).toEqual(['ASM_OPERAND_RANGE']);
  });

  it('computes jump offsets as target - pc - 1 and rejects bad targets', () => {
    expect(enc('jmp n\nn: cpy_cc r0, r0').hexWords).toEqual(['b8000000', '60000000']);
    expect(enc('jzc r0, e\ne:').errors).toEqual(['ASM_JUMP_PAST_END']);
    expect(enc('b: cpy_cc r0, r0\njmp b').errors).toContain('ASM_BACKWARD_JUMP');
  });

  it('refuses FLAGS as a destination and header-only SFRs in code', () => {
    expect(enc('cpy_cc flags, r0').errors).toEqual(['ASM_FLAGS_READ_ONLY']);
    expect(enc('cpy_cs r0, oflrld').errors).toEqual(['ASM_SFR_HEADER_ONLY']);
  });

  it('lays out .mem blocks in order, SIZE+1 words each, with # = end and ! = size', () => {
    const r = enc('.mem a 10\n.mem b 20\nrddel r0, a\nrddel r0, a#\nrddel r0, a!\nrddel r0, b\nrddel r0, b#');
    expect(r.memory.map((m) => [m.name, m.base, m.size])).toEqual([
      ['a', 0, 10],
      ['b', 11, 20],
    ]);
    expect(Array.from(r.words, (w) => w & 0xffff)).toEqual([0, 10, 10, 11, 31]);
  });

  it('converts presets: integer literals raw, everything else S.31 (probes p03, p12, p16)', () => {
    const r = enc(
      '.equ k 5\n.creg r0 k\n.creg r1 1/2\n.creg r2 -1\n.creg r3 0x10\n.mreg mr0 -0.25\n.sreg pot0_k 12\ncpy_cc r0, r0',
    );
    expect(r.errors).toEqual([]);
    expect(r.presets).toEqual([
      { target: 'r0', raw: 5 },
      { target: 'r1', raw: 0x3fffffff },
      { target: 'r2', raw: 0xffffffff },
      { target: 'r3', raw: 0x10 },
      { target: 'mr0', raw: 0xe0000001 },
      { target: 'pot0_k', raw: 12 },
    ]);
  });

  it('rejects presets the official assembler rejects', () => {
    expect(enc('.creg r0 (7)\ncpy_cc r0, r0').errors).toEqual(['ASM_PRESET_RANGE']);
    expect(enc('.creg r0 1.0\ncpy_cc r0, r0').errors).toEqual(['ASM_PRESET_RANGE']);
    expect(enc('.creg r0 -0x10\ncpy_cc r0, r0').errors).toEqual(['ASM_PRESET_RANGE']);
    expect(enc('.sreg oflorld 33\ncpy_cc r0, r0').errors).toEqual(['ASM_SFR_SPELLING']);
    expect(enc('.sreg in0 1\ncpy_cc r0, r0').errors).toEqual(['ASM_SREG_NOT_SETTABLE']);
  });

  it('gives beginner-friendly range messages', () => {
    const parsed = parseFxc('multri r0, 2');
    const d = encodeProgram(parsed.ast).diagnostics[0];
    expect(d?.message).toMatch(/out of range for MULTRI/);
    expect(d?.message).toMatch(/shift left/);
  });
});
