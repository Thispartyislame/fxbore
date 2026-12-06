/**
 * The 64-bit MAC group, ACC64 moves, SAT64, LOG2/EXP2 and the all-pass pairs, each checked against a BigInt
 * reference written straight from the formula in "FX Core Instruction Set" v1.2 (page cited per test). The
 * emulator uses double-precision integer arithmetic, so these references are independent of it. Hardware
 * parity stays UNVERIFIED (no captures); the choices the IS leaves open are listed in emulator.ts.
 */
import { describe, expect, it } from 'vitest';
import type { Emulator, PresetValue, ProgramImage } from '@fxstudio/contracts';
import { createEmulator } from './emulator.ts';
import { exp2S31, log2S526 } from './emu/log2exp2.ts';
import { lookupIsa } from './isa/table.ts';
import { toolchain } from './toolchain.ts';

const MAX64 = (1n << 63n) - 1n;
const MIN64 = -(1n << 63n);
const MAX32 = (1n << 31n) - 1n;
const MIN32 = -(1n << 31n);
const clamp = (v: bigint, lo: bigint, hi: bigint) => (v > hi ? hi : v < lo ? lo : v);
const ACC32 = 16;

/** One instruction word: opcode byte 31:24, R field 23:16, M field 15:0 (IS v1.2 p.10). */
function w(mnemonic: string, R: number, M: number): number {
  const op = lookupIsa(mnemonic)?.encoding?.opcodeByte;
  if (op === undefined) throw new Error(mnemonic);
  return ((op << 24) | ((R & 0xff) << 16) | (M & 0xffff)) >>> 0;
}

function runWords(words: number[], presets: PresetValue[]): Emulator {
  const img: ProgramImage = {
    imageVersion: 1,
    name: 't',
    instructions: Uint32Array.from(words),
    presets,
    sections: [],
    digest: '',
  };
  const e = createEmulator(48000);
  e.load(img);
  const z = new Float32Array(1);
  e.process(z, z, new Float32Array(1), new Float32Array(1), 1);
  return e;
}

const reg = (e: Emulator, n: string) => BigInt(e.readRegister!(n));
const u32 = (v: bigint) => BigInt.asUintN(32, v);
const s32 = (v: bigint) => BigInt.asIntN(32, v);

let seed = 2026;
function rnd32(): number {
  seed = (seed * 1103515245 + 12345) >>> 0;
  const hi = seed >>> 16;
  seed = (seed * 1103515245 + 12345) >>> 0;
  return (hi << 16) | (seed >>> 16) | 0;
}
const EDGE = [0, 1, -1, 0x7fffffff, -0x80000000, 0x40000000, -0x40000000, 0x12345678, -0x7fffffff];
function values(n: number): number[] {
  const out = [...EDGE];
  while (out.length < n) out.push(rnd32() >> (out.length % 5 === 0 ? out.length % 31 : 0));
  return out;
}

describe('encodings used by these tests match the assembler', () => {
  it('hand-built words equal assembled words', () => {
    const src = [
      'macrr r0, r1',
      'macri r0, -0.8',
      'macrd r0, 100',
      'macid 0.5, 111',
      'machrr r0, acc32',
      'machri r0, -0.8',
      'machrd r0, 100',
      'machid -0.75, 100',
      'apa -0.5, 300',
      'apb 0.5, 200',
      'apra r2, 300',
      'aprb r2, 200',
      'aprra r2, r3',
      'aprrb r2, r4',
      'apma r2, mr5',
      'apmb r2, mr5',
      'ldacc64u r2',
      'rdacc64l r6',
      'sat64 r7',
      'log2 r0',
      'exp2 r1',
    ].join('\n');
    const img = toolchain.assemble(src + '\n').image!;
    const s15 = (v: number) => Math.floor(Math.trunc(v * 0x7fffffff) / 65536) & 0xffff;
    const s7 = (v: number) => Math.floor(Math.trunc(v * 0x7fffffff) / 2 ** 24) & 0xff;
    expect([...img.instructions]).toEqual([
      w('macrr', 0, 1),
      w('macri', 0, s15(-0.8)),
      w('macrd', 0, 100),
      w('macid', s7(0.5), 111),
      w('machrr', 0, ACC32),
      w('machri', 0, s15(-0.8)),
      w('machrd', 0, 100),
      w('machid', s7(-0.75), 100),
      w('apa', s7(-0.5), 300),
      w('apb', s7(0.5), 200),
      w('apra', 2, 300),
      w('aprb', 2, 200),
      w('aprra', 2, 3),
      w('aprrb', 2, 4),
      w('apma', 2, 5),
      w('apmb', 2, 5),
      w('ldacc64u', 2, 0),
      w('rdacc64l', 6, 0),
      w('sat64', 7, 0),
      w('log2', 0, 0),
      w('exp2', 1, 0),
    ]);
  });
});

describe('64-bit MAC group (IS v1.2 pp.18-20), ACC64 moves (p.26), SAT64 (p.28)', () => {
  type Case = {
    op: string;
    /** R and M fields of the MAC word, given the test's registers r0 (a), r1 (b), delay word at 100. */
    fields: (imm16: number, s7: number) => [number, number];
    /** The two factors, from the IS formula. */
    factors: (a: bigint, b: bigint, imm16: bigint, s7: bigint, d16: bigint) => [bigint, bigint];
  };
  const CASES: Case[] = [
    { op: 'macrr', fields: () => [0, 1], factors: (a, b) => [a, b] }, // ACC64 += X * Y
    { op: 'macri', fields: (i) => [0, i], factors: (a, _b, i) => [a, i << 16n] }, // * {S.15, 0x0000}
    { op: 'macrd', fields: () => [0, 100], factors: (a, _b, _i, _s, d) => [a, d << 16n] }, // * {[A], 0x0000}
    { op: 'macid', fields: (_i, s) => [s, 100], factors: (_a, _b, _i, s, d) => [s << 24n, d << 16n] },
    { op: 'machrr', fields: () => [0, 1], factors: (a, b) => [a, b >> 3n] }, // X * (Y >> 3)
    { op: 'machri', fields: (i) => [0, i], factors: (a, _b, i) => [a, (i >> 3n) << 16n] }, // {(S.15>>3), 0}
    { op: 'machrd', fields: () => [0, 100], factors: (a, _b, _i, _s, d) => [a, (d >> 3n) << 16n] },
    {
      op: 'machid',
      fields: (_i, s) => [s, 100],
      factors: (_a, _b, _i, s, d) => [s << 24n, (d >> 3n) << 16n],
    },
  ];

  for (const c of CASES) {
    it(`${c.op.toUpperCase()}: ACC64 = sat64(ACC64 + 2 * X * Y) on 400 cases`, () => {
      const as = values(400);
      const bs = values(400).reverse();
      for (let i = 0; i < as.length; i++) {
        const a = as[i] as number;
        const b = bs[i] as number;
        const hi = [0, -1, 0x7fffffff, -0x80000000, rnd32(), rnd32() >> 8][i % 6] as number;
        const lo = rnd32();
        const imm16 = (rnd32() << 16) >> 16;
        const s7 = (rnd32() << 24) >> 24;
        const d16 = (b >> 16) | 0; // the delay word: WRDEL keeps r1[31:16] (p.27)
        const [R, M] = c.fields(imm16, s7);
        const e = runWords(
          [
            w('ldacc64u', 2, 0),
            w('ldacc64l', 3, 0),
            w('wrdel', 1, 100),
            w(c.op, R, M),
            w('rdacc64u', 5, 0),
            w('rdacc64l', 6, 0),
            w('sat64', 7, 0),
          ],
          [
            { target: 'r0', raw: a },
            { target: 'r1', raw: b },
            { target: 'r2', raw: hi },
            { target: 'r3', raw: lo },
          ],
        );
        const acc0 = (BigInt(hi) << 32n) | u32(BigInt(lo));
        const [x, y] = c.factors(BigInt(a), BigInt(b), BigInt(imm16), BigInt(s7), BigInt(d16));
        // S.31 x S.31 is an S.63 product: one bit left of the integer product (DS_V1 p.10).
        const want = clamp(acc0 + 2n * x * y, MIN64, MAX64);
        const got = (reg(e, 'r5') << 32n) | u32(reg(e, 'r6'));
        expect(got, `${c.op} a=${a} b=${b} imm=${imm16} s7=${s7} acc=${acc0}`).toBe(want);
        // SAT64: ACC64[63:32] << 3, saturated to S.31 (p.28).
        expect(reg(e, 'r7')).toBe(clamp((want >> 32n) * 8n, MIN32, MAX32));
      }
    });
  }

  it('CLRACC64 clears; LDACC64U/L and RDACC64U/L move each half (pp.14, 26)', () => {
    const e = runWords(
      [
        w('ldacc64u', 2, 0),
        w('ldacc64l', 3, 0),
        w('rdacc64u', 5, 0),
        w('rdacc64l', 6, 0),
        w('clracc64', 0, 0),
        w('rdacc64u', 7, 0),
        w('rdacc64l', 8, 0),
      ],
      [
        { target: 'r2', raw: -0x12345678 },
        { target: 'r3', raw: -2 },
      ],
    );
    expect([reg(e, 'r5'), reg(e, 'r6'), reg(e, 'r7'), reg(e, 'r8')]).toEqual([-0x12345678n, -2n, 0n, 0n]);
  });

  it('ACC64 keeps its value from one sample to the next (UNVERIFIED) and MACs do not touch ACC32', () => {
    const img: ProgramImage = {
      imageVersion: 1,
      name: 't',
      instructions: Uint32Array.from([w('or', 0, 0), w('macri', 0, 0x4000), w('rdacc64u', 5, 0)]),
      presets: [{ target: 'r0', raw: 0x40000000 }],
      sections: [],
      digest: '',
    };
    const e = createEmulator(48000);
    e.load(img);
    const z = new Float32Array(3);
    e.process(z, z, new Float32Array(3), new Float32Array(3), 3);
    // each pass adds 2 * 2^30 * 2^30 = 2^61 -> upper word 2^29 per sample
    expect(e.readRegister!('r5')).toBe(3 * 2 ** 29);
    expect(e.readRegister!('acc32')).toBe(0x40000000);
  });
});

describe('all-pass pairs (IS v1.2 pp.35-37)', () => {
  /** floor(a * b / 2^31) — the 32 MSBs, as MULTRR (p.20). */
  const top = (a: bigint, b: bigint) => (a * b) >> 31n;
  const sat = (v: bigint) => clamp(v, MIN32, MAX32);
  const HEAD = 200;
  const TAIL = 300;

  type Pair = {
    a: string;
    b: string;
    fieldsA: (s7: number) => [number, number];
    fieldsB: (s7: number) => [number, number];
    /** The coefficient each half multiplies by. */
    coefA: (s7: bigint, c: bigint) => bigint;
    coefB: (s7: bigint, c: bigint) => bigint;
    mreg?: true;
  };
  const PAIRS: Pair[] = [
    {
      a: 'apa',
      b: 'apb',
      fieldsA: (s) => [s, TAIL],
      fieldsB: (s) => [-s, HEAD],
      coefA: (s) => s << 24n,
      coefB: (s) => BigInt.asIntN(8, -s) << 24n,
    },
    {
      a: 'apra',
      b: 'aprb',
      fieldsA: () => [2, TAIL],
      fieldsB: () => [2, HEAD],
      coefA: (_s, c) => sat(-c), // "the 2's complement of the coefficient"; -(-1.0) saturates (UNVERIFIED)
      coefB: (_s, c) => c,
    },
    {
      a: 'aprra',
      b: 'aprrb',
      fieldsA: () => [2, 3],
      fieldsB: () => [2, 4],
      coefA: (_s, c) => sat(-c),
      coefB: (_s, c) => c,
    },
    {
      a: 'apma',
      b: 'apmb',
      fieldsA: () => [2, 5],
      fieldsB: () => [2, 5],
      coefA: (_s, c) => sat(-c),
      coefB: (_s, c) => c,
      mreg: true,
    },
  ];

  for (const p of PAIRS) {
    it(`${p.a.toUpperCase()}/${p.b.toUpperCase()} follow their formulas on 300 cases`, () => {
      const xs = values(300);
      const cs = values(300).reverse();
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i] as number; // all-pass input in ACC32
        const c = cs[i] as number; // coefficient register r2
        const s7 = (rnd32() << 24) >> 24 || -0x40;
        const tailWord = rnd32(); // r1: tail sample, or the MREG's whole value
        const e = runWords(
          [
            w('wrdel', 1, TAIL),
            w('or', 0, 0), // ACC32 = x
            w(p.a, ...p.fieldsA(s7)),
            w('cpy_cc', 10, ACC32),
            w('cpy_cc', 11, 15),
            w(p.b, ...p.fieldsB(s7)),
            w('cpy_cc', 12, ACC32),
            w('rddel', 13, HEAD),
          ],
          [
            { target: 'r0', raw: x },
            { target: 'r1', raw: tailWord },
            { target: 'r2', raw: c },
            { target: 'r3', raw: TAIL },
            { target: 'r4', raw: HEAD },
            { target: 'mr5', raw: tailWord },
          ],
        );
        // A: ACC32 = tail * coefA + ACC32, R15 = tail ({[ADDRESS], 0x0000}, or the MREG).
        const t = p.mreg ? BigInt(tailWord) : BigInt(tailWord >> 16) << 16n;
        const mid = sat(top(t, p.coefA(BigInt(s7), BigInt(c))) + BigInt(x));
        expect(reg(e, 'r10'), `${p.a} x=${x} c=${c} s7=${s7} t=${t}`).toBe(mid);
        expect(reg(e, 'r11')).toBe(t);
        // B: [head] = ACC32 (top 16 bits in delay memory, whole word in an MREG), ACC32 = ACC32 * coefB + R15.
        expect(reg(e, 'r12'), `${p.b} mid=${mid}`).toBe(sat(top(mid, p.coefB(BigInt(s7), BigInt(c))) + t));
        if (p.mreg) expect(reg(e, 'mr5')).toBe(mid);
        else expect(reg(e, 'r13')).toBe(s32((mid >> 16n) << 16n));
      }
    });
  }

  it('an APA/APB pair is an all-pass: an impulse keeps its energy (k = 0.5, 10-sample delay)', () => {
    const src = [
      '.mem ap 10',
      'cpy_cs r0, in0',
      'or r0, r0',
      'apa -0.5, ap#',
      'apb 0.5, ap',
      'cpy_sc out0, acc32',
    ].join('\n');
    const e = createEmulator(48000);
    e.load(toolchain.assemble(src + '\n').image!);
    const n = 4000;
    const inL = new Float32Array(n);
    inL[0] = 0.5;
    const outL = new Float32Array(n);
    e.process(inL, new Float32Array(n), outL, new Float32Array(n), n);
    const energy = outL.reduce((s, v) => s + v * v, 0);
    // First output: w = x - k * 0 = x, y = k * w = 0.5 * 63/128 (0.5 as S.7 is 63/128, IS p.11 truncation).
    expect(outL[0]).toBeCloseTo((0.5 * 63) / 128, 6);
    expect(energy).toBeGreaterThan(0.25 * 0.999);
    expect(energy).toBeLessThan(0.25 * 1.001);
  });
});

describe('LOG2/EXP2 in the emulator (IS v1.2 p.21)', () => {
  it('match the exact reference functions (themselves checked in emu/log2exp2.test.ts)', () => {
    for (const v of values(200)) {
      const e = runWords(
        [w('log2', 0, 0), w('cpy_cc', 1, ACC32), w('exp2', 1, 0), w('cpy_cc', 2, ACC32), w('exp2', 0, 0)],
        [{ target: 'r0', raw: v }],
      );
      expect(e.readRegister!('r1')).toBe(log2S526(v));
      expect(e.readRegister!('r2')).toBe(exp2S31(log2S526(v)));
      expect(e.readRegister!('acc32')).toBe(exp2S31(v));
    }
  });
});
