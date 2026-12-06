/**
 * Emulator throughput.
 * 1. A realistic pedal compiled from the real block library: drive -> tone -> chorus -> delay -> dry/wet
 *    mixer, with knobs on drive level, tone, delay time and feedback.
 * 2. A stress program of 1012 instructions (the program memory holds 1024, DS_V1 p.7) in a typical mix of
 *    multiplies, saturating adds, copies and delay reads/writes.
 * One `process()` call runs the program once per frame for both channels (DS_V1 p.8: one program pass per
 * sample period), so the real-time need is 48000 frames per second whether the patch is mono or stereo.
 *
 * The numbers are printed, not asserted tightly (machines differ); the assertion only catches a collapse
 * to below real time for the realistic pedal. `FXCORE_PERF_SECONDS` renders more audio for steadier numbers.
 */
import { describe, expect, it } from 'vitest';
import type { ProgramImage } from '@fxstudio/contracts';
import { compile } from '../src/compile.ts';
import { createEmulator } from '../src/emulator.ts';
import { toolchain } from '../src/toolchain.ts';
import { lowerGraph, realisticPedal } from './compile-graphs.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

function measure(image: ProgramImage, label: string): number {
  const e = createEmulator(48000);
  e.load(image);
  e.setControls({
    pots: [0.6, 0.5, 0.4, 0.5, 0, 0],
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
  });
  const block = 128;
  const inL = new Float32Array(block);
  const inR = new Float32Array(block);
  const outL = new Float32Array(block);
  const outR = new Float32Array(block);
  let seed = 7;
  for (let i = 0; i < block; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    inL[i] = (seed / 2 ** 32) * 1.6 - 0.8;
    inR[i] = inL[i] as number;
  }
  const run = (frames: number) => {
    for (let f = 0; f < frames; f += block) e.process(inL, inR, outL, outR, block);
  };
  run(48000); // warm up the JIT
  const seconds = Number(env['FXCORE_PERF_SECONDS'] ?? 2);
  const frames = Math.round(seconds * 48000);
  const t0 = performance.now();
  run(frames);
  const ms = performance.now() - t0;
  const fps = (frames / ms) * 1000;
  const n = image.instructions.length;
  console.log(
    `emulator, ${label}: ${n} instructions, ${Math.round(fps)} frames/s = ` +
      `${(fps / 48000).toFixed(1)}x real time at 48 kHz, ${((fps * n) / 1e6).toFixed(0)} M instructions/s`,
  );
  return fps;
}

describe('emulator throughput', () => {
  it('runs a realistic pedal faster than real time at 48 kHz', { timeout: 120_000 }, () => {
    const r = compile(lowerGraph(realisticPedal()));
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n');
    if (!a.image) throw new Error('did not assemble');
    expect(measure(a.image, 'realistic pedal')).toBeGreaterThan(48000);
  });

  it('reports the rate for a full-size program', { timeout: 120_000 }, () => {
    const body = [
      'multri r0, 0.5',
      'adds acc32, r1',
      'cpy_cc r1, acc32',
      'multrr r1, r2',
      'wrdel 100, acc32',
      'rddel r3, 50',
    ];
    const src = ['cpy_cs r0, in0', 'cpy_cs r2, pot0'];
    for (let i = 0; i < 168; i++) src.push(...body);
    src.push('cpy_sc out0, r3', 'cpy_sc out1, r1');
    const a = toolchain.assemble(src.join('\n') + '\n');
    if (!a.image) throw new Error('did not assemble');
    expect(a.image.instructions.length).toBe(1012);
    expect(measure(a.image, 'full-size program')).toBeGreaterThan(0);
  });
});
