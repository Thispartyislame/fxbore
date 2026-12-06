import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BLOCKS } from '@fxstudio/blocks';
import { loadProjectWithInfo, saveProject, validateGraph } from '@fxstudio/graph';
import { LESSON_PATCHES } from './lessonPatches.ts';

const dir = fileURLToPath(new URL('../../../../content/lessons/', import.meta.url));

describe('lesson patches on disk', () => {
  if (process.env.WRITE_LESSON_PATCHES) {
    for (const [rel, text] of Object.entries(LESSON_PATCHES)) writeFileSync(dir + rel, text);
  }
  for (const [rel, text] of Object.entries(LESSON_PATCHES)) {
    it(`${rel} matches the generator and loads cleanly`, () => {
      expect(existsSync(dir + rel)).toBe(true);
      const disk = readFileSync(dir + rel, 'utf8');
      expect(disk).toBe(text);
      const r = loadProjectWithInfo(disk);
      expect(r.readOnly).toBe(false);
      expect(r.diagnostics).toEqual([]);
      expect(saveProject(r.project)).toBe(disk);
      expect(validateGraph(r.project.patch, BLOCKS).filter((d) => d.severity === 'error')).toEqual([]);
    });
  }
});
