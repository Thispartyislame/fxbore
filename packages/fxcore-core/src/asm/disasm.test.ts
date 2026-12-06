import { describe, expect, it } from 'vitest';
import { SFRS } from '../chip/datasheet.ts';
import type { OperandKind } from '../isa/schema.ts';
import { ISA_TABLE } from '../isa/table.ts';
import { disassembleWords, fractionText } from './disasm.ts';
import { encodeProgram } from './encoder.ts';
import { parseFxc } from './parser.ts';
import { fractionBits } from './operands.ts';

/** Deterministic xorshift32 PRNG (no Math.random in tests either, so failures reproduce). */
function prng(seed: number): (n: number) => number {
  let s = seed >>> 0 || 1;
  return (n) => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s % n;
  };
}

const sfrNumbers = (ok: (a: string | null) => boolean): number[] =>
  SFRS.filter((s) => s.number !== null && ok(s.access)).map((s) => s.number as number);
/** The assembler enforces the SFR read/write direction, so pick legal ones per instruction. */
const SFR_WRITABLE = sfrNumbers((a) => a === 'W' || a === 'RW');
const SFR_READABLE = sfrNumbers((a) => a === 'R' || a === 'RW');
let sfrPool = SFR_READABLE;

function randomField(kind: OperandKind, rnd: (n: number) => number, maxOffset: number): number {
  switch (kind) {
    case 'creg':
    case 'cregna':
      return rnd(17); // R0-R15, ACC32
    case 'mreg':
      return rnd(128);
    case 'sfr':
      return sfrPool[rnd(sfrPool.length)] as number;
    case 'simm16':
    case 'imm16':
    case 's15':
      return rnd(0x10000);
    case 'imm5':
      return rnd(32);
    case 's7':
      return rnd(0x100);
    case 'addr':
      return rnd(0x8000);
    case 'offset':
      return rnd(maxOffset + 1);
    case 'chrsel':
      return rnd(16);
    case 'pitchsel':
      return rnd(0x40) & ~0x02;
    case 'setsel':
      return rnd(0x40);
  }
}

function assembleWords(src: string): { words: number[]; errors: string[] } {
  const parsed = parseFxc(src);
  const enc = encodeProgram(parsed.ast);
  const errors = [...parsed.diagnostics, ...enc.diagnostics]
    .filter((d) => d.severity === 'error')
    .map((d) => `${d.line}: ${d.message}`);
  return { words: Array.from(enc.words), errors };
}

describe('disassembler', () => {
  it('fractionText gives the shortest decimal that re-encodes to the same bits', () => {
    for (const raw of [0, 1, 0x3fff, 0x4000, 0x7fff, 0x8000, 0xffff, 0x1234]) {
      const v = Number(fractionText(raw, 15));
      expect(fractionBits(v, 15)).toBe(raw);
    }
  });

  it('round-trips random words of every instruction (property test, fixed seed)', () => {
    const rnd = prng(0xfc0e);
    for (let round = 0; round < 20; round++) {
      const n = ISA_TABLE.length;
      const words: number[] = [];
      for (let pc = 0; pc < n; pc++) {
        const entry = ISA_TABLE[(pc + round) % n];
        if (!entry?.encoding) throw new Error('missing encoding');
        let r = 0;
        let m = 0;
        sfrPool = entry.mnemonic === 'cpy_sc' ? SFR_WRITABLE : SFR_READABLE;
        for (const op of entry.encoding.operands) {
          const v = randomField(op.kind, rnd, n - pc - 2);
          if (op.field === 'R') r = v;
          else m = v;
        }
        words.push(((entry.encoding.opcodeByte << 24) | (r << 16) | m) >>> 0);
      }
      words.push(0x60000000); // cpy_cc r0, r0: a landing spot for the last jump
      const dis = disassembleWords(words);
      expect(dis.diagnostics).toEqual([]);
      const again = assembleWords(dis.text);
      expect(again.errors).toEqual([]);
      expect(again.words.map((w) => w.toString(16))).toEqual(words.map((w) => w.toString(16)));
    }
  });

  it('flags words with an unknown opcode', () => {
    const dis = disassembleWords([0xfe000000]);
    expect(dis.diagnostics.map((d) => d.code)).toEqual(['DISASM_INVALID_WORD']);
  });
});
