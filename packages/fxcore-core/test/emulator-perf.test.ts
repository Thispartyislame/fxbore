/**
 * Emulator throughput on a realistic pedal compiled from the real block library: drive -> tone -> chorus ->
 * delay -> dry/wet mixer, with knobs on drive level, tone, delay time and feedback. One `process()` call runs
 * the program once per frame for both channels (DS_V1 p.8: one program pass per sample period), so the
 * real-time need is 48000 frames per second whether the patch is mono or stereo.
 *
 * The number is printed, not asserted tightly (machines differ); the assertion only catches a collapse
 * to below real time. `FXCORE_PERF_SECONDS` renders more audio for steadier numbers.
 */
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.ts';
import { createEmulator } from '../src/emulator.ts';
import { toolchain } from '../src/toolchain.ts';
import { lowerGraph, realisticPedal } from './compile-graphs.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

describe('emulator throughput', () => {
  it('runs a realistic pedal faster than real time at 48 kHz', { timeout: 120_000 }, () => {
    const r = compile(lowerGraph(realisticPedal()));
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n');
    if (!a.image) throw new Error('did not assemble');
    const e = createEmulator(48000);
    e.load(a.image);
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
    const seconds = Number(env['FXCORE_PERF_SECONDS'] ?? 5);
    const frames = Math.round(seconds * 48000);
    const t0 = performance.now();
    run(frames);
    const ms = performance.now() - t0;
    const fps = (frames / ms) * 1000;
    console.log(
      `emulator: ${a.image.instructions.length} instructions, ${Math.round(fps)} frames/s = ` +
        `${(fps / 48000).toFixed(1)}x real time at 48 kHz (${frames} frames in ${ms.toFixed(0)} ms)`,
    );
    expect(fps).toBeGreaterThan(48000);
  });
});
