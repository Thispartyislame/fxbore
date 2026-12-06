/**
 * Assembler parity gate (brief §5.1): for each Complete_FXC program, our .hex must be
 * byte-identical to FXCore Asm's. Expected files: $FXCORE_REFERENCE_DIR/golden/<name>.hex
 * (official), else golden-provisional/<name>.hex.
 */
import { describe, expect, it } from 'vitest';
import { diffHex, discoverGoldenCases } from '../src/golden/harness.ts';
import { isIsaVerified } from '../src/isa/table.ts';
import { toolchain } from '../src/toolchain.ts';
import { HAVE_FIXTURES, nodeFs, REFERENCE_DIR, SKIP_REASON } from './reference.ts';

describe('golden parity (FXCore Asm byte-identical)', () => {
  if (!HAVE_FIXTURES) {
    it.skip(SKIP_REASON, () => {});
    return;
  }
  const cases = discoverGoldenCases(REFERENCE_DIR, nodeFs);

  it('discovers one case per fixture', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  for (const c of cases) {
    if (!c.expectedHexPath) {
      it.skip(`${c.name}: no expected .hex in golden/ or golden-provisional/ (awaiting official FXCore Asm outputs)`, () => {});
      continue;
    }
    if (!isIsaVerified()) {
      it.todo(
        `${c.name} [${c.provenance}]: encoder disabled until the FXCore Instruction Set document arrives`,
      );
      continue;
    }
    it(`${c.name} [${c.provenance}]`, () => {
      const result = toolchain.assemble(nodeFs.readText(c.fxcPath), { name: c.name });
      expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      if (!result.image) throw new Error('assembler produced no image');
      const diff = diffHex(nodeFs.readText(c.expectedHexPath as string), toolchain.toHex(result.image));
      if (!diff.identical) expect.fail(`${c.name}: ${diff.summary}`);
    });
  }
});
