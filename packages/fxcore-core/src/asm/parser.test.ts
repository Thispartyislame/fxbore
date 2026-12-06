import { describe, expect, it } from 'vitest';
import { parseFxc } from './parser.ts';

const codes = (src: string) => parseFxc(src).diagnostics.map((d) => d.code);

const SAMPLE = `
; a small synthetic program written for this test
.rn   temp   r0
.rn   gain   mr3
.equ  fs     48000
.equ  half   fs/2
.mem  line   half/100
.sreg pot0_k 12
.creg temp   0x1
.mreg gain   0.5
.sreg lfo0_f (2*pi()*2)/fs

start:
cpy_cs  temp, pot0_smth
multrr  temp, acc32
wrdel   line, acc32
rddel   acc32, line#
wrdld   temp, line!
jz      acc32, done
chr     lfo0|sin, line+10
done: cpy_sc out0, acc32
`;

describe('parser', () => {
  it('builds statements, a symbol table and presets', () => {
    const { ast, diagnostics } = parseFxc(SAMPLE);
    expect(diagnostics).toEqual([]);
    expect(ast.instructionCount).toBe(8);
    expect(ast.symbols.get('half')?.value).toBe(24000);
    expect(ast.symbols.get('line')).toMatchObject({ kind: 'mem', value: 240 });
    expect(ast.symbols.get('temp')).toMatchObject({ kind: 'rn', target: 'r0' });
    expect(ast.symbols.get('start')).toMatchObject({ kind: 'label', value: 0 });
    expect(ast.symbols.get('done')).toMatchObject({ kind: 'label', value: 7 });
    expect(ast.presets.map((p) => [p.directive, p.resolvedTarget, p.value])).toEqual([
      ['sreg', 'pot0_k', 12],
      ['creg', 'r0', 1],
      ['mreg', 'mr3', 0.5],
      ['sreg', 'lfo0_f', (2 * Math.PI * 2) / 48000],
    ]);
    const last = ast.statements.at(-1);
    expect(last).toMatchObject({ kind: 'instruction', mnemonic: 'cpy_sc', index: 7 });
  });

  it('is case-insensitive for mnemonics, symbols and directives (UNVERIFIED)', () => {
    expect(codes('.RN Temp R0\nCPY_CS TEMP, POT0\nJMP L1\nl1: ABS ACC32')).toEqual([]);
  });

  it('allows forward references in .equ', () => {
    const { ast, diagnostics } = parseFxc('.equ a b*2\n.equ b 3');
    expect(diagnostics).toEqual([]);
    expect(ast.symbols.get('a')?.value).toBe(6);
  });

  it.each([
    ['.foo x 1', 'ASM_UNKNOWN_DIRECTIVE'],
    ['frob r0, r1', 'ASM_UNKNOWN_MNEMONIC'],
    ['.equ a 1\n.equ A 2', 'ASM_DUPLICATE_SYMBOL'],
    ['.equ a b\n.equ b a', 'ASM_CIRCULAR_EQU'],
    ['.equ a zzz', 'ASM_UNDEFINED_SYMBOL'],
    ['.mem d -1', 'ASM_MEM_SIZE'],
    ['.mem d 1.5', 'ASM_MEM_SIZE'],
    ['.mem d r0', 'ASM_MEM_SIZE_NOT_CONSTANT'],
    ['.creg r1 in0', 'ASM_PRESET_NOT_CONSTANT'],
    ['cpy_cs r0, (1', 'ASM_SYNTAX'],
    ['cpy_cs r0, r1 r2', 'ASM_SYNTAX'],
    ['rddel acc32, r0#', 'ASM_NOT_MEMORY'],
    ['addi r0, 1/0', 'ASM_DIV_ZERO'],
  ])('%s -> %s (error)', (src, code) => {
    const d = parseFxc(src).diagnostics;
    expect(d.map((x) => x.code)).toContain(code);
    expect(d.find((x) => x.code === code)?.severity).toBe('error');
  });

  it.each([
    ['cpy_cs r0, mystery', 'ASM_UNKNOWN_SYMBOL'],
    ['abs r0, r1', 'ASM_OPERAND_COUNT'],
    ['.rn x pot0', 'ASM_RN_TARGET'],
    ['.creg mr1 0', 'ASM_PRESET_TARGET'],
    ['.mreg r1 0', 'ASM_PRESET_TARGET'],
    ['.sreg r1 0', 'ASM_PRESET_TARGET'],
    ['.rn x r16', 'ASM_RN_TARGET'],
  ])('%s -> %s (warning)', (src, code) => {
    const d = parseFxc(src).diagnostics;
    expect(d.map((x) => [x.code, x.severity])).toContainEqual([code, 'warning']);
  });

  it('gives every diagnostic a beginner message, an expert detail and a line', () => {
    const d = parseFxc('\n\nfrob r0\n.equ a zzz').diagnostics;
    expect(d.map((x) => x.line)).toEqual([3, 4]);
    for (const x of d) {
      expect(x.message.length).toBeGreaterThan(10);
      expect(x.detail?.length).toBeGreaterThan(10);
    }
  });

  it('recovers after a bad line and keeps parsing', () => {
    const { ast, diagnostics } = parseFxc('cpy_cs r0, (\nabs acc32');
    expect(diagnostics.map((d) => d.code)).toEqual(['ASM_SYNTAX']);
    expect(ast.instructionCount).toBe(1);
  });

  it('recognises datasheet names (SFRs, CREGs, bit names)', () => {
    expect(
      codes('cpy_cs r0, noise\ncpy_cs r1, bootstat\nandi flags, tapdb|in0oflo\ncpy_sc out3, flags'),
    ).toEqual([]);
    expect(codes('.sreg swdbrld 100\n.sreg oflorld 10')).toEqual([]);
  });
});
