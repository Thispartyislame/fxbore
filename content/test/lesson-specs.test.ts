/**
 * Quality gate 8 (CLAUDE.md §5): every lesson has a Playwright test that completes it by following its own
 * steps. This makes sure a new lesson can't merge without one: each lesson file must be finished, and marked
 * done, by some spec in apps/desktop/e2e.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const LESSONS = fileURLToPath(new URL('../lessons/', import.meta.url));
const E2E = fileURLToPath(new URL('../../apps/desktop/e2e/', import.meta.url));
const specs = readdirSync(E2E)
  .filter((f) => f.endsWith('.spec.ts'))
  .map((f) => readFileSync(`${E2E}${f}`, 'utf8'))
  .join('\n');
const ids = readdirSync(LESSONS)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -'.json'.length));

describe('every lesson has an e2e test that completes it (gate 8)', () => {
  it('finds the lessons', () => expect(ids.length).toBeGreaterThan(0));
  for (const id of ids)
    it(id, () => {
      const esc = id.replace(/[-]/g, '\\-');
      const finished = new RegExp(`finish\\(page, '${esc}'`).test(specs);
      const markedDone = new RegExp(`\\['${esc}'\\]\\)\\.toEqual\\(\\{[^}]*done: true`).test(specs);
      expect(finished || markedDone, `no e2e spec completes lesson ${id}`).toBe(true);
    });
});
