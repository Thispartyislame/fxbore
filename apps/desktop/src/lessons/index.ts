import { useStore } from 'zustand';
import type { LessonScript } from '@fxstudio/contracts';
import { blocks, currentAudioEngine, loadProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { emptyGraph } from '../store/patchStore.ts';
import { lessonMarkdown, lessonPatchText } from './content.ts';
import { createLessonStore, type LessonState } from './lessonStore.ts';
import { TOUR, TOUR_MARKDOWN } from './tour.ts';

export const lessonStore = createLessonStore({
  patch: patchStore,
  defs: blocks,
  patchText: lessonPatchText,
  parsePatch: (text) => loadProject(text).project.patch,
  storage: typeof localStorage === 'undefined' ? undefined : localStorage,
  // Built-in clips are not in the audio engine yet (A4); until they are, the current source keeps playing.
  play: (source) =>
    void currentAudioEngine()
      ?.setSource({ kind: 'clip', id: source })
      .catch(() => undefined),
});

export function useLesson<T>(selector: (s: LessonState) => T): T {
  return useStore(lessonStore, selector);
}

export function startLesson(script: LessonScript, atStep = 0): void {
  const md = lessonMarkdown(script.markdown) ?? '';
  lessonStore.getState().start(script, md, { atStep });
  if (!md) {
    lessonStore.setState({
      problems: [...lessonStore.getState().problems, `The lesson text file "${script.markdown}" is missing.`],
    });
  }
}

export function startTour(): void {
  patchStore.getState().load(emptyGraph());
  lessonStore.getState().start(TOUR, TOUR_MARKDOWN, { kind: 'tour' });
}
