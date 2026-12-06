import { describe, expect, it } from 'vitest';
import { parseFxc } from '../src/asm/parser.ts';
import { lookupIsa } from '../src/isa/table.ts';
import { fixtureFiles, HAVE_FIXTURES, readFixture, SKIP_REASON } from './reference.ts';

describe('official Complete_FXC examples parse cleanly', () => {
  if (!HAVE_FIXTURES) {
    it.skip(SKIP_REASON, () => {});
    return;
  }
  const files = fixtureFiles();

  it('finds the fixtures', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`${file}: zero diagnostics`, () => {
      const { ast, diagnostics } = parseFxc(readFixture(file));
      expect(diagnostics).toEqual([]);
      expect(ast.instructionCount).toBeGreaterThan(0);
    });
  }

  it('every mnemonic used in the fixtures is in the ISA table, with the observed arity', () => {
    const missing = new Set<string>();
    const arity = new Map<string, Set<number>>();
    for (const file of files) {
      for (const s of parseFxc(readFixture(file)).ast.statements) {
        if (s.kind !== 'instruction') continue;
        // Fails if a fixture mnemonic is unknown or has no encoding (IS v1.2 task 1).
        if (!lookupIsa(s.mnemonic)?.encoding) missing.add(s.mnemonic);
        const set = arity.get(s.mnemonic) ?? new Set<number>();
        set.add(s.operands.length);
        arity.set(s.mnemonic, set);
      }
    }
    expect([...missing]).toEqual([]);
    for (const [m, counts] of arity) {
      expect([...counts], m).toEqual([lookupIsa(m)?.operands.length]);
    }
  });
});
