/**
 * Bit-exact regression lock for the emulator: every test graph (real block library) is rendered for 4096
 * frames of noise with moving knobs, toggled switches and taps, and the SHA-256 of the raw output must not
 * change. Hashes were recorded with the emulator before the throughput work; any optimisation must keep
 * them. A deliberate change of semantics updates the hashes in the same commit, with a reason.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState } from '@fxstudio/contracts';
import { compile } from '../src/compile.ts';
import { createEmulator } from '../src/emulator.ts';
import { toolchain } from '../src/toolchain.ts';
import { sha256Hex } from '../src/util/sha256.ts';
import { blockCases, lowerGraph, multiCases, realisticPedal } from './compile-graphs.ts';
import { writeFileSync } from 'node:fs';
import { HASHES } from './emulator-regression.hashes.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

const FRAMES = 4096;
const BLOCK = 64;

export function renderCase(image: Parameters<ReturnType<typeof createEmulator>['load']>[0]): string {
  const e = createEmulator(48000);
  e.load(image);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 2 ** 32;
  };
  const inL = new Float32Array(BLOCK);
  const inR = new Float32Array(BLOCK);
  const outL = new Float32Array(FRAMES);
  const outR = new Float32Array(FRAMES);
  const leds: number[] = [];
  for (let f = 0; f < FRAMES; f += BLOCK) {
    const k = f / BLOCK;
    const c: ControlState = {
      pots: [0, 1, 2, 3, 4, 5].map((p) => (Math.sin(k / 7 + p) + 1) / 2) as ControlState['pots'],
      switches: [0, 1, 2, 3, 4].map((s) => ((k >> s) & 1) === 1) as ControlState['switches'],
      tap: k % 9 < 2,
      enabled: k % 23 !== 0,
    };
    e.setControls(c);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = rnd() * 1.8 - 0.9;
      inR[i] = rnd() * 1.8 - 0.9;
    }
    e.process(inL, inR, outL.subarray(f, f + BLOCK), outR.subarray(f, f + BLOCK), BLOCK);
    const [u0, u1] = e.userOutputs();
    leds.push(Number(u0) | (Number(u1) << 1));
  }
  const bytes = new Uint8Array(FRAMES * 8 + leds.length);
  bytes.set(new Uint8Array(outL.buffer), 0);
  bytes.set(new Uint8Array(outR.buffer), FRAMES * 4);
  bytes.set(leds, FRAMES * 8);
  return sha256Hex(bytes);
}

export function regressionCases() {
  const cases = [...blockCases(), ...multiCases(), { name: 'perf-pedal', graph: realisticPedal() }];
  return cases
    .filter((c) => c.name !== 'lfos-exhausted' && c.name !== 'delay-memory-overflow')
    .map((c) => {
      const r = compile(lowerGraph(c.graph));
      const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n');
      if (!a.image) throw new Error(`${c.name} did not assemble`);
      return { name: c.name, image: a.image };
    });
}

describe('emulator output is bit-identical to the recorded hashes', () => {
  it('every test graph', { timeout: 120_000 }, () => {
    const got: Record<string, string> = {};
    for (const c of regressionCases()) got[c.name] = renderCase(c.image);
    if (env['FXCORE_WRITE_HASHES'] === '1') {
      const body = Object.entries(got)
        .map(([k, v]) => `  '${k}': '${v}',`)
        .join('\n');
      writeFileSync(
        new URL('./emulator-regression.hashes.ts', import.meta.url).pathname,
        `// Recorded by FXCORE_WRITE_HASHES=1 (see emulator-regression.test.ts).\nexport const HASHES: Record<string, string> = {\n${body}\n};\n`,
      );
    }
    expect(got).toEqual(HASHES);
  });
});
