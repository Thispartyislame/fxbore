/**
 * LOG2/EXP2 (IS v1.2 p.21) against references computed a different way: natural-log and exponential power
 * series in 192-bit BigInt fixed point (ln 2 = 2 atanh(1/3)), not the squaring / square-root chains of the
 * implementation. Each result is checked by its defining inequality: r = floor(f(x)) iff r <= f(x) < r + 1.
 */
import { describe, expect, it } from 'vitest';
import { exp2FloorExact, exp2S31, log2FloorExact, log2S526 } from './log2exp2.ts';

const Q = 192n;
const ONE = 1n << Q;

/** atanh(p/q) * 2^Q by its power series. */
function atanh(p: bigint, q: bigint): bigint {
  let term = (ONE * p) / q;
  let sum = 0n;
  for (let k = 0n; term !== 0n; k++) {
    sum += term / (2n * k + 1n);
    term = (term * p * p) / (q * q);
  }
  return sum;
}
const LN2 = 2n * atanh(1n, 3n);

/** log2(y) * 2^Q for an integer y >= 1. */
function log2Fixed(y: bigint): bigint {
  const e = BigInt(y.toString(2).length - 1);
  const p2 = 1n << e;
  const lnm = 2n * atanh(y - p2, y + p2); // ln(y / 2^e)
  return ((e * LN2 + lnm) * ONE) / LN2;
}

/** 2^(k / 2^26) * 2^Q for any integer k. */
function exp2Fixed(k: bigint): bigint {
  const qi = k >> 26n; // floor
  const rem = k - (qi << 26n);
  const z = (rem * LN2) >> 26n; // rem / 2^26 * ln 2, < ln 2
  let term = ONE;
  let sum = ONE;
  for (let n = 1n; term !== 0n; n++) {
    term = (term * z) / ONE / n;
    sum += term;
  }
  return qi >= 0n ? sum << qi : sum >> -qi;
}

let seed = 99;
const rnd32 = () => {
  seed = (seed * 1103515245 + 12345) >>> 0;
  return seed | 0;
};

function checkLog2(v: number) {
  const r = log2S526(v);
  const x = BigInt(Math.abs(v));
  if (x === 0n) {
    expect(r).toBe(-0x80000000);
    return;
  }
  const X = x << (Q - 31n); // |v| as an S.31 fraction, times 2^Q
  expect(r >= -31 * 2 ** 26 && r <= 0, `LOG2 ${v} -> ${r} out of range`).toBe(true);
  expect(exp2Fixed(BigInt(r)) <= X, `LOG2 ${v} -> ${r} too big`).toBe(true);
  expect(X < exp2Fixed(BigInt(r) + 1n), `LOG2 ${v} -> ${r} too small`).toBe(true);
}

function checkExp2(v: number) {
  const y = exp2S31(v);
  if (v >= 0) {
    expect(y).toBe(0x7fffffff);
    return;
  }
  const n = BigInt(v) + 31n * (1n << 26n); // 2^(v / 2^26) * 2^31 = 2^(n / 2^26)
  if (n < 0n) {
    expect(y).toBe(0);
    return;
  }
  const s = n << (Q - 26n);
  expect(y >= 1 && y <= 0x7fffffff).toBe(true);
  expect(log2Fixed(BigInt(y)) <= s, `EXP2 ${v} -> ${y} too big`).toBe(true);
  expect(s < log2Fixed(BigInt(y) + 1n), `EXP2 ${v} -> ${y} too small`).toBe(true);
}

describe('LOG2 (IS v1.2 p.21)', () => {
  it('edge values', () => {
    expect(log2S526(0x40000000)).toBe(-1 * 2 ** 26); // log2(0.5) = -1.0
    expect(log2S526(-0x80000000)).toBe(0); // |-1.0| = 1.0 -> 0
    expect(log2S526(1)).toBe(-31 * 2 ** 26);
    expect(log2S526(0)).toBe(-0x80000000); // UNVERIFIED: log2(0) saturates
    const edge = [1, 2, 3, 5, 7, 0x7fffffff, -0x7fffffff, -1, 0x40000001, 0x3fffffff, 46341, 0xb504f33];
    for (let k = 0; k < 31; k++) edge.push(2 ** k, 2 ** k + 1, 2 ** k - 1, -(2 ** k));
    for (const v of edge) checkLog2(v);
  });

  it('3000 random values satisfy the defining inequality', () => {
    for (let i = 0; i < 3000; i++) {
      const v = rnd32();
      checkLog2(v >> (i % 31)); // spread over all magnitudes
    }
  });

  it('the fast path agrees with the exact path on 20000 random values', () => {
    for (let i = 0; i < 20000; i++) {
      const x = Math.abs(rnd32() >> (i % 31)) || 1;
      expect(log2S526(x)).toBe(log2FloorExact(x));
    }
  });
});

describe('EXP2 (IS v1.2 p.21)', () => {
  it('edge values', () => {
    expect(exp2S31(-1 * 2 ** 26)).toBe(0x40000000); // 2^-1 = 0.5
    expect(exp2S31(-31 * 2 ** 26)).toBe(1);
    expect(exp2S31(-32 * 2 ** 26)).toBe(0); // 2^-32 is below one LSB
    expect(exp2S31(0)).toBe(0x7fffffff); // UNVERIFIED: S = 0 saturates
    expect(exp2S31(12345)).toBe(0x7fffffff);
    const edge = [-1, -2, -0x80000000, -0x7fffffff, -(2 ** 26) + 1, -(2 ** 26) - 1, -31 * 2 ** 26 - 1];
    for (let k = 1; k <= 32; k++) edge.push(-k * 2 ** 26, -k * 2 ** 26 + 1, -k * 2 ** 26 - 1);
    for (const v of edge) checkExp2(v);
  });

  it('3000 random negative values satisfy the defining inequality', () => {
    for (let i = 0; i < 3000; i++) checkExp2(-(Math.abs(rnd32() >> (i % 8)) || 1));
  });

  it('the fast path agrees with the exact path on 20000 random values', () => {
    for (let i = 0; i < 20000; i++) {
      const n = Math.abs(rnd32()) % (31 * 2 ** 26);
      const v = n - 31 * 2 ** 26;
      expect(exp2S31(v)).toBe(exp2FloorExact(Math.floor(n / 2 ** 26), n % 2 ** 26));
    }
  });

  it('EXP2(LOG2(x)) gives back |x| to within the S5.26 step', () => {
    for (let i = 0; i < 2000; i++) {
      const x = Math.abs(rnd32()) || 1;
      const y = exp2S31(log2S526(x));
      expect(y <= x).toBe(true);
      expect((x - y) / x).toBeLessThan(2 ** -26 * Math.LN2 * 1.01 + 1 / x);
    }
  });
});
