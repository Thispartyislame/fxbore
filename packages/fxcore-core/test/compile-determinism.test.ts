/**
 * Determinism (ADR-005, CONTRACTS rule 1) and self-consistency of compile() on every test graph, built with
 * the real lowering. Needs no reference material, so it runs in CI.
 * - the same IR twice, and the IR with every object's keys in reverse order, give the same text and digest;
 * - lowering the same graph twice gives the same digest;
 * - every graph that compiles without errors is accepted by our own assembler, and every instruction line
 *   carries the node it came from.
 */
import { describe, expect, it } from 'vitest';
import type { IR } from '@fxstudio/contracts';
import { compile } from '../src/compile.ts';
import { toolchain } from '../src/toolchain.ts';
import { blockCases, lowerGraph, multiCases } from './compile-graphs.ts';
import { handCases } from './compile-hand.ts';

function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .reverse()
        .map((k) => [k, reverseKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

const asmText = (ir: IR) =>
  compile(ir)
    .asm.lines.map((l) => l.text)
    .join('\n') + '\n';

function digest(ir: IR): string {
  const r = toolchain.assemble(asmText(ir));
  if (!r.image) throw new Error(r.diagnostics.map((d) => d.message).join('; '));
  return r.image.digest;
}

const MUST_FAIL = new Set(['lfos-exhausted', 'delay-memory-overflow']);

describe('compile() determinism and self-consistency', () => {
  const cases = [
    ...[...blockCases(), ...multiCases()].map((c) => ({
      name: c.name,
      ir: lowerGraph(c.graph),
      graph: c.graph,
    })),
    ...handCases().map((c) => ({ ...c, graph: undefined })),
  ];
  for (const c of cases) {
    it(c.name, () => {
      const r = compile(c.ir);
      if (MUST_FAIL.has(c.name)) {
        expect(r.diagnostics.some((d) => d.severity === 'error')).toBe(true);
        expect(asmText(reverseKeys(c.ir) as IR)).toBe(asmText(c.ir));
        return;
      }
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const d = digest(c.ir);
      expect(digest(c.ir)).toBe(d);
      expect(digest(reverseKeys(c.ir) as IR)).toBe(d);
      expect(asmText(reverseKeys(c.ir) as IR)).toBe(asmText(c.ir));
      if (c.graph) expect(digest(lowerGraph(c.graph))).toBe(d);
      const instr = r.asm.lines.filter((l) => /^[a-z]/.test(l.text) && !l.text.startsWith('skip:'));
      expect(instr.every((l) => l.origin !== undefined)).toBe(true);
      const perNode = Object.values(r.report.byNode).reduce((n, x) => n + (x.instructions ?? 0), 0);
      expect(perNode).toBe(r.report.used.instructions);
    });
  }
});
