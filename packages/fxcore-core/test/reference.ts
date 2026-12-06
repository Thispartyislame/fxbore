import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { ReadonlyFs } from '../src/golden/harness.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

/** Local, gitignored reference material (ADR-004). Override with FXCORE_REFERENCE_DIR. */
export const REFERENCE_DIR = env['FXCORE_REFERENCE_DIR'] ?? '/home/user/docs/reference';
export const FIXTURE_DIR = `${REFERENCE_DIR}/ftxnoize-FXCore/Complete_FXC`;
export const HAVE_FIXTURES = existsSync(FIXTURE_DIR);
export const SKIP_REASON = `reference fixtures not found at ${FIXTURE_DIR} (set FXCORE_REFERENCE_DIR)`;

export const nodeFs: ReadonlyFs = {
  exists: (p) => existsSync(p),
  readText: (p) => readFileSync(p, 'utf8'),
  listDir: (p) => readdirSync(p),
};

export function fixtureFiles(): string[] {
  if (!HAVE_FIXTURES) return [];
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith('.fxc'))
    .sort();
}

export function readFixture(file: string): string {
  return readFileSync(`${FIXTURE_DIR}/${file}`, 'utf8');
}
