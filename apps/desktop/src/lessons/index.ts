import { useStore } from 'zustand';
import type { LessonScript, PatchGraph } from '@fxstudio/contracts';
import { blocks, currentAudioEngine, loadProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { isClip } from '../lib/sources.ts';
import { emptyGraph } from '../store/patchStore.ts';
import { lessonById, lessonMarkdown, lessonPatchText } from './content.ts';
import { createLessonStore, type LessonState } from './lessonStore.ts';
import { TOUR, TOUR_MARKDOWN } from './tour.ts';
import type { Aliases } from './goals.ts';

export const lessonStore = createLessonStore({
  patch: patchStore,
  defs: blocks,
  patchText: lessonPatchText,
  parsePatch: (text) => loadProject(text).project.patch,
  storage: typeof localStorage === 'undefined' ? undefined : localStorage,
  // A lesson `play` step picks a built-in clip (A4) as the sound that goes in; if the patch is playing, it
  // switches to it straight away (PlayControls follows the shared source).
  play: (source) => {
    if (isClip(source)) usePlayer.getState().setSourceKey(`clip:${source}`);
  },
  isPlaying: () => usePlayer.getState().owner === 'patch' && !!currentAudioEngine()?.running,
});

export function useLesson<T>(selector: (s: LessonState) => T): T {
  return useStore(lessonStore, selector);
}

export const LAST_LESSON_KEY = 'fxstudio.lastLesson';

/** The lesson the learner opened most recently (for "Continue where you left off"), or null. */
export function lastLessonId(): string | null {
  try {
    return localStorage.getItem(LAST_LESSON_KEY);
  } catch {
    return null;
  }
}

export function startLesson(script: LessonScript, atStep = 0): void {
  left = null;
  try {
    localStorage.setItem(LAST_LESSON_KEY, script.id);
  } catch {
    // Storage blocked: "continue" just can't point at it.
  }
  const md = lessonMarkdown(script.markdown) ?? '';
  // A lesson is a fresh pedal: not bypassed, switches up, pots in the middle.
  useControls.getState().resetControls();
  lessonStore.getState().start(script, md, { atStep });
  if (!md) {
    lessonStore.setState({
      problems: [...lessonStore.getState().problems, `The lesson text file "${script.markdown}" is missing.`],
    });
  }
}

export function startTour(): void {
  left = null;
  patchStore.getState().load(emptyGraph());
  useControls.getState().resetControls();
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

/** A lesson (or the tour) the learner stepped out of, e.g. by going Home, kept so it can resume exactly. */
export interface LeftLesson {
  id: string;
  kind: 'lesson' | 'tour';
  step: number;
  /** The canvas when the learner left; resuming in place needs the canvas to still be this. */
  graph: PatchGraph;
  /** The canvas when the step began (what "Reset step" goes back to). */
  stepStart: PatchGraph | null;
  auditioned: boolean;
  aliases: Aliases;
}

let left: LeftLesson | null = null;

/**
 * Leave the running lesson cleanly: its card, highlight and ghost block go away. Progress is already saved
 * at every step; this also remembers the exact spot, so `resumeLeftLesson` can pick it up with the canvas
 * untouched. A finished lesson is just closed.
 */
export function leaveLesson(): void {
  const s = lessonStore.getState();
  const a = s.active;
  if (!a) return;
  left = s.finished
    ? null
    : {
        id: a.script.id,
        kind: a.kind,
        step: s.stepIndex,
        graph: patchStore.getState().graph,
        stepStart: s.stepStart(),
        auditioned: s.auditioned,
        aliases: s.aliases,
      };
  s.exit();
}

/** The lesson last left with `leaveLesson`, while the canvas still holds it (nothing replaced or changed it). */
export function leftLesson(): LeftLesson | null {
  return left && left.graph === patchStore.getState().graph ? left : null;
}

/** Pick the left lesson up where it was, canvas untouched. False if there is none (or the canvas changed). */
export function resumeLeftLesson(): boolean {
  const l = leftLesson();
  left = null;
  if (!l) return false;
  const resume = { stepStart: l.stepStart, auditioned: l.auditioned, aliases: l.aliases };
  if (l.kind === 'tour') {
    lessonStore.getState().start(TOUR, TOUR_MARKDOWN, { kind: 'tour', atStep: l.step, resume });
    return true;
  }
  const script = lessonById(l.id);
  if (!script) return false;
  lessonStore.getState().start(script, lessonMarkdown(script.markdown) ?? '', { atStep: l.step, resume });
  return true;
}
