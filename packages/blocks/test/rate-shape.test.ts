import { describe, expect, it } from 'vitest';
import type { Operand } from '@fxstudio/contracts';
import { emitRateShape, emitShape, s15Encoded, type Shape, type Taper } from '../src/index.ts';

/**
 * A float model of the few instructions the shapes use, with S.15 immediates as the official assembler encodes
 * them (truncate(v * (2^31 - 1)) >> 16, ADR-012) and S.31 header presets exact. Good to ~1e-9, far below the
 * S.15 effects under test.
 */
function evaluate(shape: Shape, s: number, rate: boolean): { value: number; ops: string[]; consts: number } {
  const lines: Array<[string, Operand[]]> = [];
  const emit = (op: string, ...args: Operand[]) => lines.push([op, args]);
  const consts: number[] = [];
  const constant = (v: number): Operand => {
    consts.push(v);
    return { sym: `k${consts.length - 1}` };
  };
  const src = { sym: 'src' };
  const dst = { sym: 'dst' };
  const shaped = rate ? emitRateShape(emit, src, dst, shape, constant) : emitShape(emit, src, dst, shape);
  if (!shaped) return { value: s, ops: [], consts: 0 };
  const reg: Record<string, number> = { src: s, dst: 0, ACC32: 0 };
  consts.forEach((v, i) => (reg[`k${i}`] = v));
  const rd = (o: Operand): number =>
    'imm' in o ? s15Encoded(o.imm) : reg['sym' in o ? o.sym : 'phys' in o ? o.phys : '']!;
  const sat = (x: number) => Math.max(-1, Math.min(1 - 2 ** -31, x));
  for (const [op, [a, b]] of lines) {
    if (op === 'multri') reg.ACC32 = rd(a!) * rd(b!);
    else if (op === 'multrr') reg.ACC32 = rd(a!) * rd(b!);
    else if (op === 'addsi' || op === 'adds') reg.ACC32 = sat(rd(a!) + rd(b!));
    else if (op === 'sra') reg.ACC32 = rd(a!) / 2 ** (b as { imm: number }).imm;
    else if (op === 'sls') reg.ACC32 = sat(rd(a!) * 2 ** (b as { imm: number }).imm);
    else if (op === 'cpy_cc') reg[(a as { sym: string }).sym] = rd(b!);
    else throw new Error(`unexpected ${op}`);
  }
  return { value: reg.dst!, ops: lines.map(([op]) => op), consts: consts.length };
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

  it('costs what emitShape does for a plain or log curve; +1 inverted or antilog; +1 for a narrow span', () => {
    const count = (shape: Shape, rate: boolean) => evaluate(shape, 0.5, rate).ops.length;
    const wide = { lo: 0.05 / 20, hi: 1, invert: false };
    expect(count({ ...wide, taper: 'linear' }, true)).toBe(count({ ...wide, taper: 'linear' }, false));
    expect(count({ ...wide, taper: 'log' }, true)).toBe(count({ ...wide, taper: 'log' }, false));
    expect(count({ ...wide, taper: 'antilog' }, true)).toBe(count({ ...wide, taper: 'antilog' }, false) + 1);
    expect(count({ ...wide, taper: 'linear', invert: true }, true)).toBe(
      count({ ...wide, taper: 'linear', invert: true }, false) + 1,
    );
    const narrow = { lo: 1 / 20, hi: 1.5 / 20, invert: false, taper: 'linear' as const };
    expect(count(narrow, true)).toBe(count(narrow, false) + 1);
  });

  it('adds the slow end with ADDSI when S.15 holds it to 0.01%, else from one S.31 preset', () => {
    // 0.05 Hz of 20 (81.92 steps): a preset. 10 Hz of 20 (0.5, exactly 16384 steps): ADDSI, no register.
    const pre = evaluate({ lo: 0.05 / 20, hi: 1, taper: 'linear', invert: false }, 0, true);
    expect(pre.consts).toBe(1);
    expect(pre.ops).toEqual(['multri', 'adds', 'cpy_cc']);
    const half = evaluate({ lo: 0.5, hi: 1, taper: 'linear', invert: false }, 0, true);
    expect(half.consts).toBe(0);
    expect(half.ops).toEqual(['multri', 'addsi', 'cpy_cc']);
    expect(half.value).toBe(0.5);
  });

  it('passes the identity through and falls back to emitShape outside a rate range', () => {
    expect(evaluate({ lo: 0, hi: 1, taper: 'linear', invert: false }, 0.3, true).ops).toEqual([]);
    const cross = { lo: -0.5, hi: 0.5, taper: 'linear' as const, invert: false };
    expect(evaluate(cross, 0.3, true)).toEqual(evaluate(cross, 0.3, false));
  });
});
