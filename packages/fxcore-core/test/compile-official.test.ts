/**
 * compile() output vs the official assembler (ADR-012). For every block (defaults, every enum/bool option,
 * all bindable params bound) and the multi-block graphs in compile-graphs.ts, built with the real lowering:
 * 1. compile with `.mem` delay names and with numeric delay addresses;
 * 2. the official FXCoreCmdAsm 2026.1 must accept both, with identical bytes;
 * 3. our own assembler must give byte-identical .hex.
 * Hand-written IRs (compile-hand.ts) cover immediates, presets, sub-symbols, spills and Raw ASM.
 * Graphs that must fail (too many LFOs, too much delay memory) must fail with the right diagnostic, and the
 * official assembler must reject the delay-overflow text too.
 * Runs only where dotnet and the official tool are installed; outputs are cached under
 * $FXCORE_REFERENCE_DIR/compile-cache (never committed).
 */
import { describe, expect, it } from 'vitest';
import { diffHex } from '../src/golden/harness.ts';
import { compile } from '../src/compile.ts';
import { toolchain } from '../src/toolchain.ts';
import { blockCases, lowerGraph, multiCases } from './compile-graphs.ts';
import { handCases } from './compile-hand.ts';
import { assembleOfficial, HAVE_OFFICIAL_ASM, OFFICIAL_ASM } from './official.ts';
import { REFERENCE_DIR } from './reference.ts';

const MUST_FAIL: Record<string, string> = {
  'lfos-exhausted': 'RES_SINE_LFOS_FULL',
  'delay-memory-overflow': 'RES_DELAY_FULL',
};

const text = (lines: Array<{ text: string }>) => lines.map((l) => l.text).join('\n') + '\n';

describe('compile() output is accepted by the official assembler, byte-identical to ours', () => {
  if (!HAVE_OFFICIAL_ASM) {
    it.skip(`official assembler or dotnet not found (${OFFICIAL_ASM}; set FXCORE_OFFICIAL_ASM)`, () => {});
    return;
  }
  const graphCases = [...blockCases(), ...multiCases()];
  const hand = handCases();

  it(
    `${graphCases.length} graphs + ${hand.length} hand-written IRs x 2 delay styles`,
    { timeout: 900_000 },
    async () => {
      const programs = new Map<string, string>();
      const expectFail = new Map<string, string>();
      const cases = [...graphCases.map((c) => ({ name: c.name, ir: lowerGraph(c.graph) })), ...hand];
      for (const { name, ir } of cases) {
        const c = { name };
        for (const style of ['mem', 'address'] as const) {
          const r = compile(ir, { delayStyle: style });
          const key = `${c.name.replace(/[^A-Za-z0-9_-]/g, '_')}.${style}`;
          const must = MUST_FAIL[c.name];
          if (must) {
            expect(
              r.diagnostics.map((d) => d.code),
              c.name,
            ).toContain(must);
            expectFail.set(key, must);
          } else {
            expect(
              r.diagnostics.filter((d) => d.severity === 'error'),
              c.name,
            ).toEqual([]);
          }
          programs.set(key, text(r.asm.lines));
        }
      }
      const official = await assembleOfficial(`${REFERENCE_DIR}/compile-cache`, programs);
      let identical = 0;
      let styleSame = 0;
      const problems: string[] = [];
      for (const [key, src] of programs) {
        const theirs = official.get(key)?.hex ?? null;
        const must = expectFail.get(key);
        if (must) {
          // With `.mem` the official assembler must refuse the overflow as well (numeric addresses it can't check).
          if (must === 'RES_DELAY_FULL' && key.endsWith('.mem') && theirs !== null)
            problems.push(`${key}: official accepted an overflow`);
          continue;
        }
        if (theirs === null) {
          problems.push(
            `${key}: official rejected: ${(official.get(key)?.lst ?? '')
              .split('\n')
              .filter((l) => /error/i.test(l))
              .join(' | ')}`,
          );
          continue;
        }
        const ours = toolchain.assemble(src, { name: key });
        if (!ours.image) {
          problems.push(
            `${key}: our assembler rejected: ${ours.diagnostics.map((d) => d.message).join('; ')}`,
          );
          continue;
        }
        if (diffHex(theirs, toolchain.toHex(ours.image)).identical) identical++;
        else problems.push(`${key}: hex differs`);
        if (key.endsWith('.mem')) {
          const other = official.get(key.replace(/\.mem$/, '.address'))?.hex ?? null;
          if (other !== null && diffHex(theirs, other).identical) styleSame++;
          else problems.push(`${key}: .mem and numeric-address forms differ`);
        }
      }
      console.log(
        `compile parity: ${programs.size} programs, ${identical} byte-identical with the official assembler, ` +
          `${styleSame} .mem/address pairs identical, ${expectFail.size} expected failures`,
      );
      expect(problems).toEqual([]);
      expect(identical).toBe(programs.size - expectFail.size);
    },
  );
});
