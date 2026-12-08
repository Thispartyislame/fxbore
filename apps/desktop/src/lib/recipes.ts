/**
 * Example pedals ("recipes", brief §4.6) from content/recipes/, bundled by Vite the same data-only way as the
 * lessons: adding a recipe is a new `.fxstudio` file plus an entry in `index.json`, with no code change.
 */
import { create } from 'zustand';

/** One line of "What the controls do". */
export interface RecipeControl {
  /** The control's name as the virtual pedal shows it ("Pot 1", "Switch 3", "Footswitch"). */
  control: string;
  does: string;
}

/** An entry of content/recipes/index.json. */
export interface Recipe {
  id: string;
  title: string;
  /** The `.fxstudio` file, relative to content/recipes/. */
  file: string;
  summary: string;
  controls: RecipeControl[];
}

const ROOT = '../../../../content/recipes/';

const indexes = import.meta.glob<Recipe[]>('../../../../content/recipes/index.json', {
  eager: true,
  import: 'default',
});
const projects = import.meta.glob<string>('../../../../content/recipes/*.fxstudio', {
  eager: true,
  query: '?raw',
  import: 'default',
});

/** Every recipe in index order, skipping any whose project file is missing. */
export const RECIPES: Recipe[] = (indexes[ROOT + 'index.json'] ?? []).filter(
  (r) => typeof projects[ROOT + r.file] === 'string',
);

export function recipeById(id: string): Recipe | undefined {
  return RECIPES.find((r) => r.id === id);
}

/**
 * The recipe's `.fxstudio` text, with the program name set to the recipe's title (what the top bar shows
 * and what Save suggests as the file name).
 */
export function recipeProjectText(r: Recipe): string | undefined {
  const text = projects[ROOT + r.file];
  if (text === undefined) return undefined;
  try {
    const doc = JSON.parse(text) as { patch?: { globals?: { programName?: string } } };
    if (doc.patch?.globals) doc.patch.globals.programName = r.title;
    return JSON.stringify(doc);
  } catch {
    // Let the normal project loader explain what is wrong with it.
    return text;
  }
}

/**
 * The recipe on the canvas, if the last thing loaded was a recipe. `loadSeq` is the patch store's load count
 * right after it was opened: any later load (new patch, Open…, a lesson) moves on, so its notes go away.
 */
export const useOpenedRecipe = create<{ id: string | null; loadSeq: number }>()(() => ({
  id: null,
  loadSeq: -1,
}));
