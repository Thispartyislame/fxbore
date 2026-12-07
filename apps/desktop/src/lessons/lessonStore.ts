/**
 * Lesson engine: runs a `LessonScript` inside the live editor. Steps run their actions on entry,
 * goals are re-checked on every graph change, and progress is saved to localStorage.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { BlockDef, BlockType, LessonScript, LessonStep, PatchGraph } from '@fxstudio/contracts';
import type { PatchState } from '../store/patchStore.ts';
import { evaluateGoal, type Aliases } from './goals.ts';
import { parseSections } from './markdown.ts';

export const PROGRESS_KEY = 'fxstudio.lessonProgress';

export interface LessonProgress {
  /** Index of the step the learner last reached. */
  step: number;
  done: boolean;
}

export interface Ghost {
  type: BlockType;
  position: { x: number; y: number };
  /** How many blocks of this type existed when the ghost appeared; it hides once one more is added. */
  baseCount: number;
}

export interface ActiveLesson {
  script: LessonScript;
  sections: Record<string, string>;
  kind: 'lesson' | 'tour';
}

/** 0 = no hint shown, 1 = nudge, 2 = stronger hint, 3 = "show me" applied. */
export type HintLevel = 0 | 1 | 2 | 3;

export interface LessonState {
  active: ActiveLesson | null;
  stepIndex: number;
  hintLevel: HintLevel;
  aliases: Aliases;
  auditioned: boolean;
  goalMet: boolean;
  finished: boolean;
  highlight: string | null;
  ghost: Ghost | null;
  /** Content problems found while running (e.g. a missing patch file). Shown to the learner. */
  problems: string[];
  progress: Record<string, LessonProgress>;

  start(script: LessonScript, markdown: string, opts?: StartOptions): void;
  next(): void;
  skip(): void;
  resetStep(): void;
  hint(): void;
  showMe(): void;
  exit(): void;
  markAuditioned(): void;
  /** The canvas as it was when the current step began ("Reset step" goes back to it), or null. */
  stepStart(): PatchGraph | null;
}

export interface StartOptions {
  kind?: 'lesson' | 'tour';
  atStep?: number;
  /**
   * Resume a lesson the learner left (e.g. to visit Home) without touching the canvas: no start patch, no
   * replay of earlier steps, and the step's own `loadPatch` actions are skipped. `stepStart` is what
   * "Reset step" goes back to (the canvas when the step first began).
   */
  resume?: { stepStart: PatchGraph | null; auditioned?: boolean; aliases?: Aliases };
}

export interface LessonDeps {
  patch: StoreApi<PatchState>;
  defs: ReadonlyMap<BlockType, BlockDef>;
  /** Patch text by path relative to content/lessons/ (undefined if missing). */
  patchText(rel: string): string | undefined;
  /** Parse a `.fxstudio` file into its PatchGraph (throws on a bad file). */
  parsePatch(text: string): PatchGraph;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined;
  play?(source: string): void;
  /**
   * True while the simulator is playing the patch. A lesson (or step) that starts while sound is already
   * playing counts as auditioned: the learner is hearing it, and Play shows "Stop".
   */
  isPlaying?(): boolean;
}

function readProgress(storage: LessonDeps['storage']): Record<string, LessonProgress> {
  try {
    const raw = storage?.getItem(PROGRESS_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : {};
    return v && typeof v === 'object' ? (v as Record<string, LessonProgress>) : {};
  } catch {
    return {};
  }
}

export function createLessonStore(deps: LessonDeps): StoreApi<LessonState> {
  let snapshot: PatchGraph | null = null;

  const store = createStore<LessonState>()((set, get) => {
    const step = (): LessonStep | undefined => get().active?.script.steps[get().stepIndex];

    const saveProgress = (id: string, p: LessonProgress) => {
      const progress = { ...get().progress, [id]: p };
      set({ progress });
      try {
        deps.storage?.setItem(PROGRESS_KEY, JSON.stringify(progress));
      } catch {
        // Storage full or blocked: progress just isn't remembered.
      }
    };

    const problem = (msg: string) => set({ problems: [...get().problems, msg] });

    /** Loads a lesson patch into the editor. Returns false (and reports why) if it can't. */
    const loadPatch = (rel: string): boolean => {
      const text = deps.patchText(rel);
      if (text === undefined) {
        problem(`This lesson needs the file "${rel}", but it isn't in the app.`);
        return false;
      }
      try {
        deps.patch.getState().load(deps.parsePatch(text));
        return true;
      } catch (e) {
        problem(`The lesson file "${rel}" couldn't be opened: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    };

    const evaluate = () => {
      const s = step();
      if (!s) return;
      if (!s.goal) {
        if (!get().goalMet) set({ goalMet: true });
        return;
      }
      const r = evaluateGoal(s.goal, {
        graph: deps.patch.getState().graph,
        auditioned: get().auditioned,
        aliases: get().aliases,
        defs: deps.defs,
      });
      set(r.ok ? { goalMet: true, aliases: r.aliases } : { goalMet: false });
    };

    const enter = (index: number, keep?: { stepStart: PatchGraph | null }) => {
      const a = get().active;
      if (!a) return;
      const s = a.script.steps[index];
      set({ stepIndex: index, hintLevel: 0, highlight: null, ghost: null, goalMet: false });
      if (!get().auditioned && deps.isPlaying?.()) set({ auditioned: true });
      if (!s) return;
      if (!(s.textRef in a.sections))
        problem(`Step "${s.id}" points at text "${s.textRef}", which the lesson file doesn't have.`);
      for (const act of s.actions) {
        if (act.kind === 'highlight') set({ highlight: act.target });
        else if (act.kind === 'loadPatch') {
          if (!keep) loadPatch(act.patch);
        } else if (act.kind === 'play') deps.play?.(act.source);
        else if (act.kind === 'ghostBlock') {
          // Resuming: count from the step's start, so a block the learner already dropped still counts.
          const from = keep?.stepStart ?? deps.patch.getState().graph;
          const baseCount = from.nodes.filter((n) => n.type === act.type).length;
          set({ ghost: { type: act.type, position: act.position, baseCount } });
        }
      }
      snapshot = keep ? (keep.stepStart ?? deps.patch.getState().graph) : deps.patch.getState().graph;
      if (a.kind === 'lesson' || a.kind === 'tour') saveProgress(a.script.id, { step: index, done: false });
      evaluate();
    };

    /** State an earlier step would have left behind: its patch loads and its solution patch. */
    const replayTo = (script: LessonScript, atStep: number) => {
      for (const s of script.steps.slice(0, atStep)) {
        for (const act of s.actions) if (act.kind === 'loadPatch') loadPatch(act.patch);
        if (s.solution?.patch) loadPatch(s.solution.patch);
      }
    };

    const advance = () => {
      const a = get().active;
      if (!a) return;
      const n = get().stepIndex + 1;
      if (n >= a.script.steps.length) {
        set({ finished: true, highlight: null, ghost: null });
        saveProgress(a.script.id, { step: a.script.steps.length - 1, done: true });
      } else {
        enter(n);
      }
    };

    return {
      active: null,
      stepIndex: 0,
      hintLevel: 0,
      aliases: {},
      auditioned: false,
      goalMet: false,
      finished: false,
      highlight: null,
      ghost: null,
      problems: [],
      progress: readProgress(deps.storage),

      start(script, markdown, opts = {}) {
        const kind = opts.kind ?? 'lesson';
        set({
          active: { script, sections: parseSections(markdown), kind },
          aliases: opts.resume?.aliases ?? {},
          auditioned: !!opts.resume?.auditioned || (deps.isPlaying?.() ?? false),
          finished: false,
          problems: [],
        });
        const at = Math.max(0, Math.min(opts.atStep ?? 0, script.steps.length - 1));
        if (opts.resume) {
          enter(at, opts.resume);
          return;
        }
        if (script.startPatch) loadPatch(script.startPatch);
        if (at > 0) replayTo(script, at);
        enter(at);
      },
      next() {
        if (!get().goalMet) return;
        advance();
      },
      skip() {
        advance();
      },
      resetStep() {
        if (snapshot) deps.patch.getState().load(snapshot);
        set({ hintLevel: 0 });
        evaluate();
      },
      hint() {
        const h = get().hintLevel;
        if (h < 2) set({ hintLevel: (h + 1) as HintLevel });
      },
      showMe() {
        const s = step();
        if (!s?.solution) return;
        if (s.solution.patch) loadPatch(s.solution.patch);
        const ghost = get().ghost;
        s.solution.addNodes?.forEach((n, i) => {
          const ps = deps.patch.getState();
          if (ps.graph.nodes.some((x) => x.id === n.id)) return;
          const pos = ghost?.type === n.type ? ghost.position : { x: 64 + i * 256, y: 192 };
          ps.addNode(n.type, pos, n.id);
        });
        set({ hintLevel: 3 });
        evaluate();
      },
      exit() {
        set({ active: null, highlight: null, ghost: null, finished: false, problems: [] });
      },
      stepStart() {
        return get().active ? snapshot : null;
      },
      markAuditioned() {
        if (get().auditioned) return;
        set({ auditioned: true });
        evaluate();
      },
    };
  });

  deps.patch.subscribe((s, prev) => {
    if (s.graph !== prev.graph && store.getState().active && !store.getState().finished) {
      // Re-check the goal against the new graph.
      const st = store.getState();
      const cur = st.active?.script.steps[st.stepIndex];
      if (!cur?.goal) return;
      const r = evaluateGoal(cur.goal, {
        graph: s.graph,
        auditioned: st.auditioned,
        aliases: st.aliases,
        defs: deps.defs,
      });
      store.setState(r.ok ? { goalMet: true, aliases: r.aliases } : { goalMet: false });
    }
  });

  return store;
}
