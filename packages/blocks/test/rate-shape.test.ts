import { describe, expect, it } from 'vitest';
import type { Operand } from '@fxstudio/contracts';
import { emitRateShape, emitShape, s15Encoded, type Shape, type Taper } from '../src/index.ts';

/**
 * A float model of the few instructions the shapes use, with S.15 immediates as the official assembler encodes
 * them (truncate(v * (2^31 - 1)) >> 16, ADR-012) and ADDI's integer in S.31 LSBs. Good to ~1e-9, far below the
 * S.15 effects under test.
 */
function evaluate(shape: Shape, s: number, rate: boolean): { value: number; ops: string[] } {
  const lines: Array<[string, Operand[]]> = [];
  const emit = (op: string, ...args: Operand[]) => lines.push([op, args]);
  const src = { sym: 'src' };
  const dst = { sym: 'dst' };
  const shaped = rate ? emitRateShape(emit, src, dst, shape) : emitShape(emit, src, dst, shape);
  if (!shaped) return { value: s, ops: [] };
  const reg: Record<string, number> = { src: s, dst: 0, ACC32: 0 };
  const rd = (o: Operand): number =>
    'imm' in o ? s15Encoded(o.imm) : reg['sym' in o ? o.sym : 'phys' in o ? o.phys : '']!;
  const sat = (x: number) => Math.max(-1, Math.min(1 - 2 ** -31, x));
  for (const [op, [a, b]] of lines) {
    if (op === 'multri') reg.ACC32 = rd(a!) * rd(b!);
    else if (op === 'multrr') reg.ACC32 = rd(a!) * rd(b!);
    else if (op === 'addsi') reg.ACC32 = sat(rd(a!) + rd(b!));
    else if (op === 'addi') reg.ACC32 = rd(a!) + (b as { imm: number }).imm / 2 ** 31;
    else if (op === 'sra') reg.ACC32 = rd(a!) / 2 ** (b as { imm: number }).imm;
    else if (op === 'sls') reg.ACC32 = sat(rd(a!) * 2 ** (b as { imm: number }).imm);
    else if (op === 'cpy_cc') reg[(a as { sym: string }).sym] = rd(b!);
    else throw new Error(`unexpected ${op}`);
  }
  return { value: reg.dst!, ops: lines.map(([op]) => op) };
}

const curve = (shape: Shape, s: number): number => {
  const [a, b] = shape.invert ? [shape.hi, shape.lo] : [shape.lo, shape.hi];
  const g = shape.taper === 'log' ? s * s : shape.taper === 'antilog' ? 1 - (1 - s) ** 2 : s;
  return a + (b - a) * g;
};

describe('emitRateShape: the binding shape of an LFO rate', () => {
  const tapers: Taper[] = ['linear', 'log', 'antilog'];
  // 0.05..20 Hz and 0.3..8 Hz of a 20 Hz top; 0.05..5 Hz of a 5 Hz top; a narrow 1..1.5 Hz.
  const ranges = [
    [0.05 / 20, 1],
    [0.3 / 20, 8 / 20],
    [0.05 / 5, 1],
    [1 / 20, 1.5 / 20],
  ] as const;
  const positions = [0, 1 / 4096, 0.1, 0.5, 0.9, 4095 / 4096];

  it('follows the same curves as emitShape, within 0.007% of the value everywhere', () => {
    let worst = 0;
    let worstOld = 0;
    for (const [lo, hi] of ranges)
      for (const taper of tapers)
        for (const invert of [false, true])
          for (const s of positions) {
            const shape = { lo, hi, taper, invert };
            const want = curve(shape, s);
            const got = evaluate(shape, s, true).value;
            const old = evaluate(shape, s, false).value;
            worst = Math.max(worst, Math.abs(got / want - 1));
            worstOld = Math.max(worstOld, Math.abs(old / want - 1));
            expect(Math.abs(got / want - 1), `${lo}..${hi} ${taper} ${invert} s=${s}`).toBeLessThan(7e-5);
          }
    console.log(
      `emitRateShape worst error ${(worst * 100).toFixed(4)}% of the value (emitShape: ${(worstOld * 100).toFixed(2)}%)`,
    );
    expect(worstOld).toBeGreaterThan(0.005); // emitShape's slow end really was off (by 1.1% or more)
  });

  it('costs emitShape + 1 (the ADDI) for a plain or log curve; +1 more inverted or antilog, or for a narrow span', () => {
    const count = (shape: Shape, rate: boolean) => evaluate(shape, 0.5, rate).ops.length;
    const wide = { lo: 0.05 / 20, hi: 1, invert: false };
    for (const [shape, extra] of [
      [{ ...wide, taper: 'linear' }, 1],
      [{ ...wide, taper: 'log' }, 1],
      [{ ...wide, taper: 'antilog' }, 2],
      [{ ...wide, taper: 'linear', invert: true }, 2],
      [{ lo: 1 / 20, hi: 1.5 / 20, invert: false, taper: 'linear' }, 2],
    ] as Array<[Shape, number]>) {
      expect(count(shape, true), JSON.stringify(shape)).toBe(count(shape, false) + extra);
    }
  });

  it('adds the slow end with ADDI + ADDSI to 1 LSB; ADDSI alone when S.15 holds it to 0.01%', () => {
    // 0.05 Hz of 20 (81.92 steps of 2^-15): 82 steps with ADDSI, minus 0.08 of a step (5243 LSBs) with ADDI.
    const fine = evaluate({ lo: 0.05 / 20, hi: 1, taper: 'linear', invert: false }, 0, true);
    expect(fine.ops).toEqual(['multri', 'addi', 'addsi', 'cpy_cc']);
    expect(Math.abs(fine.value / (0.05 / 20) - 1)).toBeLessThan(1e-6);
    // 10 Hz of 20 (0.5, exactly 16384 steps): ADDSI alone, exact.
    const half = evaluate({ lo: 0.5, hi: 1, taper: 'linear', invert: false }, 0, true);
    expect(half.ops).toEqual(['multri', 'addsi', 'cpy_cc']);
    expect(half.value).toBe(0.5);
  });

  it('passes the identity through and falls back to emitShape outside a rate range', () => {
    expect(evaluate({ lo: 0, hi: 1, taper: 'linear', invert: false }, 0.3, true).ops).toEqual([]);
    const cross = { lo: -0.5, hi: 0.5, taper: 'linear' as const, invert: false };
    expect(evaluate(cross, 0.3, true)).toEqual(evaluate(cross, 0.3, false));
  });
});
