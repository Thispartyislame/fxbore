/** Lesson content from content/lessons/, bundled by Vite (data only: adding a lesson needs no code). */
import type { LessonScript } from '@fxstudio/contracts';

const ROOT = '../../../../content/lessons/';

const scripts = import.meta.glob<LessonScript>('../../../../content/lessons/*.json', {
  eager: true,
  import: 'default',
});
const markdown = import.meta.glob<string>('../../../../content/lessons/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const patches = import.meta.glob<string>('../../../../content/lessons/patches/*.fxstudio', {
  eager: true,
  query: '?raw',
  import: 'default',
});

/** All lesson scripts, ordered by unit then id. */
export const LESSONS: LessonScript[] = Object.values(scripts).sort(
  (a, b) => a.unit - b.unit || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
);

export function lessonById(id: string): LessonScript | undefined {
  return LESSONS.find((l) => l.id === id);
}

/** Markdown file text by its path relative to content/lessons/ (LessonScript.markdown). */
export function lessonMarkdown(rel: string): string | undefined {
  return markdown[ROOT + rel];
}

/** `.fxstudio` text by its path relative to content/lessons/, e.g. "patches/thru.fxstudio". */
export function lessonPatchText(rel: string): string | undefined {
  return patches[ROOT + rel];
}
