/**
 * LOG2 and EXP2 (IS v1.2 p.21), read literally as the exact mathematical functions:
 * - LOG2: ACC32 = log2(|CREG|) in S5.26, CREG read as an S.31 fraction, so the result lies in -31.0 … 0.0;
 * - EXP2: ACC32 = 2^CREG, CREG in S5.26 and negative (S = 1), result an S.31 fraction.
 * The S.31 reading of LOG2's input is inferred from EXP2's rule that its S5.26 input must be negative
 * (2^x < 1 only for x < 0), which makes EXP2(LOG2(x)) = |x|.
 *
 * UNVERIFIED (IS v1.2 p.21 says none of this; questions for Steve):
 * - rounding: we truncate toward minus infinity (keep the MSBs, as MULTRR does); the hardware may round or
 *   use an approximation (table or piecewise-linear) whose error is undocumented;
 * - LOG2 of 0 (log2 0 = -inf): we saturate to 0x80000000 (-32.0);
 * - EXP2 of a non-negative input (S = 0, "must be 1"): we saturate to 0x7FFFFFFF (2^x >= 1.0).
 *
 * Both have a fast double-precision path and, whenever the double result is within 1e-5 of a rounding
 * boundary, an exact path in BigInt fixed point (160 fraction bits), so the result is the exact floor for
 * every input (tests check this against independent BigInt references in log2exp2.test.ts).
 */

const ONE26 = 67108864; // 2^26
const P = 160n; // fraction bits of the exact paths
const ONE_P = 1n << P;
const NEAR = 1e-5;

/** floor(log2(x / 2^31) * 2^26) for an integer 1 <= x <= 2^31, exact. */
export function log2FloorExact(x: number): number {
  let e = 0;
  while (2 ** (e + 1) <= x) e++;
  // m = x / 2^e in [1, 2), as m * 2^P.
  let m = (BigInt(x) << P) >> BigInt(e);
  let bits = 0;
  for (let i = 0; i < 26; i++) {
    m = (m * m) >> P;
    bits <<= 1;
    if (m >= 2n * ONE_P) {
      m >>= 1n;
      bits |= 1;
    }
  }
  return (e - 31) * ONE26 + bits;
}

/** LOG2 (IS v1.2 p.21): S5.26 log2 of |v|, v an S.31 register value. */
export function log2S526(v: number): number {
  const x = Math.abs(v); // |-2^31| = 2^31 is fine here: we work in doubles
  if (x === 0) return -0x80000000; // UNVERIFIED: log2(0)
  const t = (Math.log2(x) - 31) * ONE26;
  const f = Math.floor(t);
  const d = t - f;
  if (d > NEAR && d < 1 - NEAR) return f;
  return log2FloorExact(x);
}

/** c[j] = 2^(2^(j-26)) * 2^P for j = 0..25 (the weight of fraction bit j of an S5.26 exponent). */
let EXP_CONST: bigint[] | undefined;

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  // Newton from above: x0 = 2^ceil(bits/2) >= sqrt(n); the iterates fall monotonically to floor(sqrt(n)).
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

function expConstants(): bigint[] {
  if (EXP_CONST) return EXP_CONST;
  const c: bigint[] = new Array<bigint>(26);
  let v = 2n * ONE_P; // 2^(2^0) * 2^P
  for (let j = 25; j >= 0; j--) {
    v = isqrt(v << P); // sqrt(v / 2^P) * 2^P
    c[j] = v;
  }
  EXP_CONST = c;
  return c;
}

/** floor(2^(i + f / 2^26)) for 0 <= i <= 30 and 0 <= f < 2^26, exact. */
export function exp2FloorExact(i: number, f: number): number {
  const c = expConstants();
  let acc = ONE_P;
  for (let j = 0; j < 26; j++) if ((f >> j) & 1) acc = (acc * (c[j] as bigint)) >> P;
  return Number((acc << BigInt(i)) >> P);
}

/** EXP2 (IS v1.2 p.21): S.31 value of 2^x, x an S5.26 register value. */
export function exp2S31(v: number): number {
  if (v >= 0) return 0x7fffffff; // UNVERIFIED: S must be 1; 2^x >= 1.0 saturates
  const n = v + 31 * ONE26; // 2^(v/2^26) * 2^31 = 2^(n/2^26)
  if (n < 0) return 0; // below one LSB
  const i = Math.floor(n / ONE26);
  const f = n - i * ONE26;
  const t = 2 ** i * Math.pow(2, f / ONE26);
  const fl = Math.floor(t);
  const d = t - fl;
  if (d > NEAR && d < 1 - NEAR) return fl;
  return exp2FloorExact(i, f);
}
