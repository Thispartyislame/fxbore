/**
 * The assembler-parity and round-trip gates (CLAUDE.md §5.1, §5.3) need the local, gitignored reference
 * material (ADR-004), so on any machine without it they skip themselves. CI is such a machine. Before every
 * merge the Orchestrator runs `pnpm check:full`, which sets FXCORE_REQUIRE_REFERENCE=1: then a missing
 * reference folder or official assembler is a failure here, not a silent skip.
 */
import { describe, expect, it } from 'vitest';
import { FIXTURE_DIR, HAVE_FIXTURES } from './reference.ts';
import { HAVE_OFFICIAL_ASM, OFFICIAL_ASM } from './official.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const REQUIRED = env['FXCORE_REQUIRE_REFERENCE'] === '1';

describe.runIf(REQUIRED)('reference material is present (FXCORE_REQUIRE_REFERENCE=1)', () => {
  it(`has the official example programs (${FIXTURE_DIR})`, () => {
    expect(HAVE_FIXTURES).toBe(true);
  });
  it(`has the official assembler and dotnet (${OFFICIAL_ASM})`, () => {
    expect(HAVE_OFFICIAL_ASM).toBe(true);
  });
});
