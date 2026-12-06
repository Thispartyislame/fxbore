/**
 * Differential fuzz against the official assembler: random programs (test/fuzz/generate.ts) must be
 * accepted or rejected exactly when FXCoreCmdAsm accepts or rejects them, and accepted ones must give
 * a byte-identical .hex. Runs only where dotnet and the official tool are installed; official
 * outputs are cached under $FXCORE_REFERENCE_DIR/fuzz-cache (never committed).
 * Set FXCORE_FUZZ_SEEDS (comma list) and FXCORE_FUZZ_COUNT to explore further.
 */
import { describe, expect, it } from 'vitest';
import { diffHex } from '../src/golden/harness.ts';
import { toolchain } from '../src/toolchain.ts';
import { generateProgram } from './fuzz/generate.ts';
import { assembleOfficial, HAVE_OFFICIAL_ASM, OFFICIAL_ASM } from './official.ts';
import { REFERENCE_DIR } from './reference.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const SEEDS = (env['FXCORE_FUZZ_SEEDS'] ?? '20261206').split(',').map(Number);
const COUNT = Number(env['FXCORE_FUZZ_COUNT'] ?? 1000);

interface Counts {
  identical: number;
  bothReject: number;
  hexDiffers: string[];
  weAcceptTheyReject: string[];
  weRejectTheyAccept: string[];
}

describe('differential fuzz vs the official assembler', () => {
  if (!HAVE_OFFICIAL_ASM) {
    it.skip(`official assembler or dotnet not found (${OFFICIAL_ASM}; set FXCORE_OFFICIAL_ASM)`, () => {});
    return;
  }
  for (const seed of SEEDS) {
    it(`seed ${seed}: ${COUNT} programs, 0 mismatches`, { timeout: 900_000 }, async () => {
      const programs = new Map<string, string>();
      for (let n = 0; n < COUNT; n++)
        programs.set(`f${String(n).padStart(5, '0')}`, generateProgram(seed, n));
      const official = await assembleOfficial(`${REFERENCE_DIR}/fuzz-cache/seed-${seed}`, programs);
      const c: Counts = {
        identical: 0,
        bothReject: 0,
        hexDiffers: [],
        weAcceptTheyReject: [],
        weRejectTheyAccept: [],
      };
      for (const [name, src] of programs) {
        const theirs = official.get(name)?.hex ?? null;
        const r = toolchain.assemble(src, { name });
        const ours =
          r.image && !r.diagnostics.some((d) => d.severity === 'error') ? toolchain.toHex(r.image) : null;
        if (theirs === null && ours === null) c.bothReject++;
        else if (theirs === null) c.weAcceptTheyReject.push(name);
        else if (ours === null) c.weRejectTheyAccept.push(`${name}: ${r.diagnostics[0]?.message ?? ''}`);
        else if (diffHex(theirs, ours).identical) c.identical++;
        else c.hexDiffers.push(name);
      }
      console.log(
        `fuzz seed ${seed}: ${c.identical} identical, ${c.bothReject} both reject, ` +
          `${c.hexDiffers.length} hex differs, ${c.weAcceptTheyReject.length} we accept/they reject, ` +
          `${c.weRejectTheyAccept.length} we reject/they accept`,
      );
      expect(c.identical).toBeGreaterThan(COUNT / 5);
      expect(c.hexDiffers).toEqual([]);
      expect(c.weAcceptTheyReject).toEqual([]);
      expect(c.weRejectTheyAccept).toEqual([]);
    });
  }
});
