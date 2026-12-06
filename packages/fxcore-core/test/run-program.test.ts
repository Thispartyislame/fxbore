/** runProgram(): the rendering helper other agents use for emulated audio assertions (brief §5 gate 5). */
import { describe, expect, it } from 'vitest';
import type { ControlState, ProgramImage } from '@fxstudio/contracts';
import { compile } from '../src/compile.ts';
import { createEmulator, EmulatorUnsupportedError } from '../src/emulator.ts';
import { DEFAULT_CONTROLS, runProgram } from '../src/index.ts';
import { toolchain } from '../src/toolchain.ts';
import { fractionBits } from '../src/asm/operands.ts';
import { graph, lowerGraph, realisticPedal } from './compile-graphs.ts';

function asm(src: string): ProgramImage {
  const a = toolchain.assemble(src);
  if (!a.image) throw new Error(a.diagnostics.map((d) => d.message).join('\n'));
  return a.image;
}
function fromGraph(g: Parameters<typeof lowerGraph>[0]): ProgramImage {
  return asm(
    compile(lowerGraph(g))
      .asm.lines.map((l) => l.text)
      .join('\n') + '\n',
  );
}
const knobs = (p0: number): ControlState => ({ ...DEFAULT_CONTROLS, pots: [p0, 0, 0, 0, 0, 0] });
const noise = (n: number, seed: number) => {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    a[i] = (seed / 2 ** 32) * 1.6 - 0.8;
  }
  return a;
};
const sine = (hz: number, n: number, amp = 0.5) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / 48000));
const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

describe('runProgram', () => {
  it('gives exactly what createEmulator + process gives', () => {
    const img = fromGraph(realisticPedal());
    const inL = noise(5000, 1);
    const inR = noise(5000, 2);
    const c = { ...DEFAULT_CONTROLS, pots: [0.6, 0.5, 0.4, 0.5, 0, 0] } as ControlState;
    const [l, r] = runProgram(img, [inL, inR], c, 5000);
    const e = createEmulator(48000);
    e.load(img);
    e.setControls(c);
    const outL = new Float32Array(5000);
    const outR = new Float32Array(5000);
    e.process(inL, inR, outL, outR, 5000);
    expect(l).toEqual(outL);
    expect(r).toEqual(outR);
    expect(rms(l)).toBeGreaterThan(0.01); // it really made sound
  });

  it('is pure: same arguments, same samples, whatever ran before', () => {
    const img = fromGraph(realisticPedal());
    const x = noise(3000, 3);
    const a = runProgram(img, [x], knobs(0.5));
    runProgram(asm('cpy_cs r0, in0\ncpy_sc out0, r0\n'), [noise(3000, 9)]);
    const b = runProgram(img, [x], knobs(0.5));
    expect(b[0]).toEqual(a[0]);
    expect(b[1]).toEqual(a[1]);
    expect(a[0].length).toBe(3000); // frames defaults to the longest input
  });

  it('applies control changes from their frame on', () => {
    const img = asm('cpy_cs r0, pot0\ncpy_sc out0, r0\n'); // OUT0 = POT0, 12 bits in 30..19 (DS_V1 p.21)
    const [l] = runProgram(
      img,
      [],
      [
        { at: 10, controls: knobs(1) },
        { at: 20, controls: knobs(0.5) },
      ],
      30,
    );
    expect(l[9]).toBe(0);
    expect(l[10]).toBe((4095 * 2 ** 19) / 2 ** 31);
    expect(l[19]).toBe((4095 * 2 ** 19) / 2 ** 31);
    expect(l[20]).toBe((2048 * 2 ** 19) / 2 ** 31); // round(0.5 * 4095)
    expect(() =>
      runProgram(
        img,
        [],
        [
          { at: 5, controls: knobs(1) },
          { at: 1, controls: knobs(0) },
        ],
        9,
      ),
    ).toThrow(RangeError);
  });

  it('reads a missing channel and samples past the input as silence', () => {
    const img = asm('cpy_cs r0, in0\ncpy_cs r1, in1\ncpy_sc out0, r0\ncpy_sc out1, r1\n');
    const [l, r] = runProgram(img, [Float32Array.of(0.5, -0.25)], undefined, 4);
    expect([...l]).toEqual([0.5, -0.25, 0, 0]);
    expect([...r]).toEqual([0, 0, 0, 0]);
  });

  it('refuses a program the emulator cannot run', () => {
    expect(() => runProgram(asm('.mem pd 1024\npitch rmp0|l1024|xf0, pd\n'), [], undefined, 1)).toThrow(
      EmulatorUnsupportedError,
    );
  });

  it('example block assertion: one-pole low-pass at 1 kHz matches its own transfer function', () => {
    const g = graph(
      'lp',
      [
        ['in', 'io.input'],
        ['lp', 'filter.onepole', { freq: { kind: 'const', value: 1000 } }],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'lp.in'],
        ['lp.out', 'out.l'],
      ],
    );
    const img = fromGraph(g);
    // y += k (x - y), k the S.15 coefficient A2's codegen emits for 1 kHz: |H| = k / |1 - (1 - k) e^-jw|.
    const k = fractionBits(1 - Math.exp((-2 * Math.PI * 1000) / 48000), 15) / 2 ** 15;
    const gainDb = (hz: number) => {
      const w = (2 * Math.PI * hz) / 48000;
      const re = 1 - (1 - k) * Math.cos(w);
      const im = (1 - k) * Math.sin(w);
      return 20 * Math.log10(k / Math.hypot(re, im));
    };
    const level = (hz: number) => {
      const [l] = runProgram(img, [sine(hz, 24000)]);
      return 20 * Math.log10(rms(l.subarray(4800)) / rms(sine(hz, 24000).subarray(4800)));
    };
    expect(level(5000) - level(200)).toBeLessThan(-10);
    for (const hz of [200, 1000, 5000]) expect(level(hz)).toBeCloseTo(gainDb(hz), 1);
  });
});
