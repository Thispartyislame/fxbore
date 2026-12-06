/**
 * End to end: graph -> lower -> compile -> our assembler -> emulator, with hand-computed expectations from
 * IS v1.2 semantics. Hardware parity is UNVERIFIED (no captures yet).
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { compile } from '../src/compile.ts';
import { createEmulator } from '../src/emulator.ts';
import { toolchain } from '../src/toolchain.ts';
import { fractionBits } from '../src/asm/operands.ts';
import { blockCases, graph, lowerGraph, multiCases } from './compile-graphs.ts';

const MAX = 0x7fffffff;
const c = (value: number | string | boolean): ParamBinding => ({ kind: 'const', value });

function render(g: PatchGraph, input: (i: number) => number, n: number) {
  const r = compile(lowerGraph(g));
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n');
  if (!a.image) throw new Error('did not assemble');
  const e = createEmulator(48000);
  e.load(a.image);
  const inL = Float32Array.from({ length: n }, (_, i) => input(i));
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  e.process(inL, new Float32Array(n), outL, outR, n);
  return { outL, outR };
}

function emulate(g: PatchGraph, input: (i: number) => number, n: number) {
  const { outL, outR } = render(g, input, n);
  return {
    l: [...outL].map((v) => Math.round(v * 2 ** 31)),
    r: [...outR].map((v) => Math.round(v * 2 ** 31)),
  };
}

const s31 = (v: number) => Math.round(Math.fround(v) * 2 ** 31);
const mul = (a: number, b: number) => {
  const p = (BigInt(a) * BigInt(b)) >> 31n;
  return Number(p > BigInt(MAX) ? BigInt(MAX) : p);
};
/** What an S.31 value looks like after the float32 audio output. */
const f32 = (v: number) => Math.round(Math.fround(v / 2 ** 31) * 2 ** 31);
const sat = (x: number) => Math.min(MAX, Math.max(-0x80000000, x));
const chain = (id: string, type: string, params: Record<string, ParamBinding>) =>
  graph(
    id,
    [
      ['in', 'io.input'],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['b.out', 'out.l'],
      ['in.r', 'out.r'],
    ],
  );

describe('compiled blocks on the emulator', () => {
  it('util.gain -6 dB = MULTRI with the S.15 coefficient (IS p.21)', () => {
    const k = (fractionBits(10 ** (-6 / 20), 15) << 16) | 0;
    const xs = [0.5, -0.25, 0.9, -1, 0.001];
    const o = emulate(chain('gain', 'util.gain', { amount: c(-6) }), (i) => xs[i % xs.length] as number, 10);
    expect(o.l).toEqual(Array.from({ length: 10 }, (_, i) => f32(mul(s31(xs[i % xs.length] as number), k))));
  });

  it('time.delay 10 ms, no feedback: the input comes back 480 samples later as its top 16 bits', () => {
    const o = emulate(
      chain('dly', 'time.delay', { time: c(10), feedback: c(0) }),
      (i) => (i === 3 ? 0.3 : 0),
      600,
    );
    const hits = o.l.flatMap((v, i) => (v !== 0 ? [[i, v]] : []));
    expect(hits).toEqual([[483, (s31(0.3) >> 16) * 65536]]);
  });

  it('filter.onepole lowpass follows y += k * (x - y) exactly (IS pp.14-15, p.21)', () => {
    const fs = 48000;
    const k = (fractionBits(1 - Math.exp((-2 * Math.PI * 1000) / fs), 15) << 16) | 0;
    const o = emulate(chain('lp', 'filter.onepole', { freq: c(1000) }), () => 0.5, 50);
    const x = s31(0.5);
    let y = 0;
    const want: number[] = [];
    for (let i = 0; i < 50; i++) {
      y = sat(mul(sat(x - y), k) + y);
      want.push(f32(y));
    }
    expect(o.l).toEqual(want);
  });

  it('18 chained one-poles (5 states spilled to MREGs) compute exactly what 18 separate filters would', () => {
    const g = multiCases().find((x) => x.name === 'parallel-filters-spill')!.graph;
    expect(compile(lowerGraph(g)).diagnostics.map((d) => d.code)).toEqual(['RES_CORE_REGS_SPILLED']);
    const fs = 48000;
    const ks = Array.from(
      { length: 18 },
      (_, i) => (fractionBits(1 - Math.exp((-2 * Math.PI * (200 + 300 * i)) / fs), 15) << 16) | 0,
    );
    const xs = (i: number) => Math.sin(i / 3) * 0.7;
    const o = emulate(g, xs, 200);
    const ys = new Array<number>(18).fill(0);
    const want: number[] = [];
    for (let i = 0; i < 200; i++) {
      let x = s31(xs(i));
      for (let f = 0; f < 18; f++) {
        ys[f] = sat(mul(sat(x - (ys[f] as number)), ks[f] as number) + (ys[f] as number));
        x = ys[f] as number;
      }
      want.push(f32(x));
    }
    expect(o.l).toEqual(want);
  });

  // A full second (48000 samples) is kept on purpose: it wraps the 32768-word delay memory, so every delay
  // line is read after being overwritten. Explicit timeout: this renders ~40 programs and must not fail
  // just because other test runs share the machine.
  it(
    'every test graph that compiles runs for a second of noise with finite output',
    { timeout: 120_000 },
    () => {
      let seed = 1;
      const noise = () => {
        seed = (seed * 1103515245 + 12345) >>> 0;
        return (seed / 2 ** 32) * 1.6 - 0.8;
      };
      let ran = 0;
      for (const cse of [...blockCases(), ...multiCases()]) {
        if (cse.name === 'lfos-exhausted' || cse.name === 'delay-memory-overflow') continue;
        const o = render(cse.graph, noise, 48000);
        const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1;
        expect(o.outL.every(ok) && o.outR.every(ok), cse.name).toBe(true);
        ran++;
      }
      expect(ran).toBeGreaterThan(30);
    },
  );
});
