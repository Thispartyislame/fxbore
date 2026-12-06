import { useStore } from 'zustand';
import type { LessonScript } from '@fxstudio/contracts';
import { blocks, currentAudioEngine, loadProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { usePlayer } from '../store/player.ts';
import { isClip } from '../lib/sources.ts';
import { emptyGraph } from '../store/patchStore.ts';
import { lessonById, lessonMarkdown, lessonPatchText } from './content.ts';
import { createLessonStore, type LessonState } from './lessonStore.ts';
import { TOUR, TOUR_MARKDOWN } from './tour.ts';

export const lessonStore = createLessonStore({
  patch: patchStore,
  defs: blocks,
  patchText: lessonPatchText,
  parsePatch: (text) => loadProject(text).project.patch,
  storage: typeof localStorage === 'undefined' ? undefined : localStorage,
  // A lesson `play` step picks a built-in clip (A4) as the Simulator's sound; if the patch is playing, the
  // Simulator switches to it straight away (TransportPane follows the shared source).
  play: (source) => {
    if (isClip(source)) usePlayer.getState().setSourceKey(`clip:${source}`);
  },
  isPlaying: () => usePlayer.getState().owner === 'patch' && !!currentAudioEngine()?.running,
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

/** True when opening this lesson would replace blocks the learner has on the canvas. */
export function lessonReplacesPatch(id: string): boolean {
  const script = lessonById(id);
  return !!script?.startPatch && patchStore.getState().graph.nodes.length > 0;
}

/** Open a lesson by id (e.g. from a "Learn why" link). Returns false if no lesson has that id. */
export function openLessonById(id: string): boolean {
  const script = lessonById(id);
  if (!script) return false;
  startLesson(script);
  return true;
}
