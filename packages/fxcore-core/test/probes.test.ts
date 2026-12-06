/**
 * Probe parity: tiny programs written by us (test/probes/*.fxc) that pin down assembler behaviour the
 * official examples do not exercise. Each was assembled with the official FXCoreCmdAsm 2026.1; its
 * outputs live only in the local, gitignored $FXCORE_REFERENCE_DIR/probes (ADR-004).
 * - pNN_*.fxc: the official tool produced a .hex; ours must be byte-identical.
 * - eNN_*.fxc: the official tool rejected the program (first line says "official: error"); ours must
 *   report at least one error and produce no image.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffHex } from '../src/golden/harness.ts';
import { toolchain } from '../src/toolchain.ts';
import { REFERENCE_DIR } from './reference.ts';

const PROBE_SRC = fileURLToPath(import.meta.url).replace(/[^/\\]+$/, 'probes/');
const PROBE_OUT = `${REFERENCE_DIR}/probes`;
const files = readdirSync(PROBE_SRC)
  .filter((f) => f.endsWith('.fxc'))
  .sort();

describe('assembler probes (official FXCoreCmdAsm behaviour)', () => {
  it('has probe sources', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const f of files) {
    const name = f.replace(/\.fxc$/, '');
    const src = readFileSync(`${PROBE_SRC}${f}`, 'utf8');
    if (/official: error/.test(src.split('\n')[0] ?? '')) {
      it(`${name} is rejected like the official assembler`, () => {
        const r = toolchain.assemble(src);
        expect(r.diagnostics.some((d) => d.severity === 'error')).toBe(true);
        expect(r.image).toBeUndefined();
      });
      continue;
    }
    const hexPath = `${PROBE_OUT}/${name}.hex`;
    if (!existsSync(hexPath)) {
      it.skip(`${name}: no official output at ${hexPath}`, () => {});
      continue;
    }
    it(`${name} matches the official .hex`, () => {
      const r = toolchain.assemble(src, { name });
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      if (!r.image) throw new Error('no image');
      const diff = diffHex(readFileSync(hexPath, 'utf8'), toolchain.toHex(r.image));
      if (!diff.identical) expect.fail(`${name}: ${diff.summary}`);
    });
  }
});
