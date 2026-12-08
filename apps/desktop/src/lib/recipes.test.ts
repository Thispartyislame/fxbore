import { describe, expect, it } from 'vitest';
import { compilePatch, loadProject } from '../services.ts';
import { RECIPES, recipeById, recipeProjectText } from './recipes.ts';

describe('example pedals (content/recipes)', () => {
  it('bundles every recipe in index.json, Awkward Teen Phase first', () => {
    expect(RECIPES.length).toBeGreaterThan(0);
    expect(RECIPES[0]!.id).toBe('awkward-teen-phase');
    expect(new Set(RECIPES.map((r) => r.id)).size).toBe(RECIPES.length);
    expect(recipeById('awkward-teen-phase')?.title).toBe('Awkward Teen Phase');
    expect(recipeById('nope')).toBeUndefined();
  });

  for (const r of RECIPES) {
    it(`${r.id}: has words for Home and opens as a patch that compiles, named after its title`, () => {
      expect(r.title.trim()).not.toBe('');
      expect(r.summary.trim()).not.toBe('');
      expect(r.controls.length).toBeGreaterThan(0);
      for (const c of r.controls) {
        expect(c.control.trim()).not.toBe('');
        expect(c.does.trim()).not.toBe('');
      }
      const text = recipeProjectText(r);
      expect(text).toBeDefined();
      const loaded = loadProject(text!);
      expect(loaded.readOnly).toBe(false);
      expect(loaded.project.patch.globals.programName).toBe(r.title);
      const compiled = compilePatch(loaded.project.patch);
      expect(compiled.image).not.toBeNull();
      expect(compiled.sim.ok).toBe(true);
    });
  }
});
