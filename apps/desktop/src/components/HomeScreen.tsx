import { useEffect, useRef, useState } from 'react';
import type { LessonScript } from '@fxstudio/contracts';
import { LESSONS, lessonById } from '../lessons/content.ts';
import { lastLessonId, leftLesson, startLesson, startTour, useLesson } from '../lessons/index.ts';
import type { LessonProgress } from '../lessons/lessonStore.ts';
import { useUi } from '../store/ui.ts';
import { usePatch } from '../store/index.ts';
import { getStartScreen, setStartScreen } from '../lib/startScreen.ts';
import { buildLabel } from '../buildInfo.ts';
import { fileLabel, listRecent, removeRecent, type RecentProject } from '../lib/recent.ts';
import { confirmReplace, newPatch, openProjectText, openRecipe, type NewPatchKind } from '../lib/project.ts';
import { RECIPES, type Recipe } from '../lib/recipes.ts';
import { OpenProjectInput } from './ProjectButtons.tsx';
import { RecipeControls } from './RecipeControls.tsx';
import { closeHome } from '../lib/home.ts';

/** Unit names from the curriculum (brief §4.6). App UI text. */
const UNIT_NAMES: Record<number, string> = {
  1: 'Basics',
  2: 'First effects',
  3: 'Combining effects',
  4: 'Modulation',
  5: 'Space',
  6: 'Advanced',
  7: 'Build your own pedal',
};

type Status = 'new' | 'started' | 'done';
const statusOf = (p: LessonProgress | undefined): Status => (p?.done ? 'done' : p ? 'started' : 'new');

/** The lesson "Continue" points at: the one left a moment ago, else the last opened (unfinished), else the next new one. */
function continueTarget(progress: Record<string, LessonProgress>): {
  lesson: LessonScript;
  step: number;
  started: boolean;
} | null {
  const left = leftLesson();
  const l = left?.kind === 'lesson' ? lessonById(left.id) : undefined;
  if (l && left) return { lesson: l, step: left.step, started: true };
  const lastId = lastLessonId();
  const last = lastId ? lessonById(lastId) : undefined;
  if (last && !progress[last.id]?.done)
    return { lesson: last, step: progress[last.id]?.step ?? 0, started: !!progress[last.id] };
  const next = LESSONS.find((x) => !progress[x.id]?.done);
  return next ? { lesson: next, step: progress[next.id]?.step ?? 0, started: !!progress[next.id] } : null;
}

const when = (at: number) => {
  const d = new Date(at);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? `today ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

function HouseIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" className="icon">
      <path
        d="M3 9.5 10 3.5l7 6V17h-4.5v-4.5h-5V17H3z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The top bar's Home button. */
export function HomeButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="btn home-btn"
      onClick={onClick}
      title="Home: lessons, new patch, open, recent patches"
      aria-label="Home"
      data-testid="home-button"
    >
      <HouseIcon />
      <span className="tb-home">Home</span>
    </button>
  );
}

/**
 * The main menu. Shown on launch (after the first-run welcome) and from the top bar's Home button. Esc or
 * "Back to the editor" returns to exactly where you were, a lesson included.
 */
export function HomeScreen({ onWelcomeAgain }: { onWelcomeAgain: () => void }) {
  const open = useUi((s) => s.home);
  const learnMode = useUi((s) => s.learnMode);
  const setLearn = useUi((s) => s.setLearnMode);
  const progress = useLesson((s) => s.progress);
  const programName = usePatch((s) => s.graph.globals.programName);
  const nodeCount = usePatch((s) => s.graph.nodes.length);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [skipHome, setSkipHome] = useState(() => getStartScreen() === 'editor');
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal?.();
      setRecent(listRecent());
    }
    if (!open && d.open) d.close();
  }, [open]);

  if (!open) return <dialog ref={ref} className="home" aria-label="Home" data-testid="home" />;

  const target = continueTarget(progress);
  const done = LESSONS.filter((l) => progress[l.id]?.done).length;
  const units = [...new Set(LESSONS.map((l) => l.unit))];
  const left = leftLesson();

  /** Open a lesson: the one just left resumes in place; any other asks before replacing unsaved work. */
  const openLesson = async (l: LessonScript, step: number) => {
    if (left?.kind === 'lesson' && left.id === l.id && step === left.step) {
      closeHome();
      return;
    }
    if (l.startPatch && !(await confirmReplace('start this lesson'))) return;
    useUi.setState({ home: false });
    startLesson(l, step);
  };
  const startNew = async (kind: NewPatchKind) => {
    if (!(await confirmReplace('start a new patch'))) return;
    newPatch(kind);
    useUi.setState({ home: false });
  };
  const openRecent = async (r: RecentProject) => {
    if (!(await confirmReplace('open another patch'))) return;
    if (openProjectText(r.text, r.file)) useUi.setState({ home: false });
    else setRecent(listRecent());
  };
  const openExample = async (r: Recipe) => {
    if (!(await confirmReplace('open this example pedal'))) return;
    if (openRecipe(r)) useUi.setState({ home: false });
  };
  const tour = async () => {
    if (!(await confirmReplace('take the tour'))) return;
    useUi.setState({ home: false });
    startTour();
  };

  return (
    <dialog
      ref={ref}
      className="home"
      aria-labelledby="home-title"
      onCancel={(e) => {
        e.preventDefault();
        closeHome();
      }}
      data-testid="home"
    >
      <div className="home-inner">
        <header className="home-head">
          <div className="home-brand">
            <span className="home-logo" aria-hidden="true">
              <svg viewBox="0 0 32 32" width="32" height="32">
                <rect x="3" y="3" width="26" height="26" rx="7" fill="var(--accent)" />
                <path
                  d="M8 18c2.5 0 2.5-6 5-6s2.5 8 5 8 2.5-6 5-6"
                  fill="none"
                  stroke="var(--accent-ink)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </svg>
            </span>
            <div>
              <h1 id="home-title">FXCore Studio</h1>
              <p className="home-tagline">
                Design your own guitar pedal, hear it, then put it on a real chip.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn home-back"
            onClick={closeHome}
            data-testid="home-back"
            title={`Back to the editor${nodeCount > 0 ? `: ${programName}` : ''} (Esc)`}
          >
            Back to the editor
            {nodeCount > 0 && <span className="home-back-sub">{programName}</span>}
            <kbd>Esc</kbd>
          </button>
        </header>

        <div className="home-grid">
          <section className="home-col" aria-labelledby="home-lessons-title">
            {target && (
              <div className="home-hero" data-testid="home-continue-card">
                <p className="home-kicker">
                  {target.started ? 'Continue where you left off' : done ? 'Next lesson' : 'Start here'}
                </p>
                <h2 className="home-hero-title">{target.lesson.title}</h2>
                <p className="home-hero-meta">
                  Unit {target.lesson.unit} · {UNIT_NAMES[target.lesson.unit] ?? ''}
                  {target.started && ` · Step ${target.step + 1} of ${target.lesson.steps.length}`}
                </p>
                <div
                  className="home-bar"
                  role="progressbar"
                  aria-label={`${target.lesson.title} progress`}
                  aria-valuemin={0}
                  aria-valuemax={target.lesson.steps.length}
                  aria-valuenow={target.started ? target.step : 0}
                >
                  <div
                    style={{
                      width: `${((target.started ? target.step : 0) / target.lesson.steps.length) * 100}%`,
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-big"
                  onClick={() => void openLesson(target.lesson, target.started ? target.step : 0)}
                  data-testid="home-continue"
                  data-lesson={target.lesson.id}
                >
                  {target.started ? `Continue lesson` : 'Start lesson'} →
                </button>
              </div>
            )}

            <div className="home-section-head">
              <h2 id="home-lessons-title" className="home-h2">
                Lessons
              </h2>
              <span className="home-count" data-testid="home-lessons-done">
                {done} of {LESSONS.length} done
              </span>
            </div>
            {units.map((u) => (
              <div key={u} className="home-unit">
                <h3 className="home-unit-title">
                  Unit {u} · {UNIT_NAMES[u] ?? ''}
                </h3>
                <ul className="home-lessons">
                  {LESSONS.filter((l) => l.unit === u).map((l) => {
                    const p = progress[l.id];
                    const st = statusOf(p);
                    const step = st === 'started' ? (p?.step ?? 0) : 0;
                    return (
                      <li key={l.id}>
                        <button
                          type="button"
                          className={`home-lesson is-${st}`}
                          onClick={() => void openLesson(l, step)}
                          data-testid={`home-lesson-${l.id}`}
                          data-status={st}
                        >
                          <span className="home-lesson-mark" aria-hidden="true">
                            {st === 'done' ? '✓' : ''}
                          </span>
                          <span className="home-lesson-title">{l.title}</span>
                          <span className="home-lesson-meta">
                            {st === 'done'
                              ? 'Done · do it again'
                              : st === 'started'
                                ? `Step ${step + 1} of ${l.steps.length}`
                                : `${l.steps.length} steps`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <p className="home-note">
              More lessons arrive as the app grows. Your progress stays on this computer.
            </p>
          </section>

          <div className="home-col">
            <section className="home-card" aria-labelledby="home-start-title">
              <h2 id="home-start-title" className="home-h2">
                Make a pedal
              </h2>
              <div className="home-actions">
                <button
                  type="button"
                  className="home-action"
                  onClick={() => void startNew('thru')}
                  data-testid="home-new-thru"
                >
                  <span className="home-action-icon" aria-hidden="true">
                    ⇢
                  </span>
                  <span>
                    <span className="home-action-title">New patch</span>
                    <span className="home-action-sub">
                      Input and Output already connected. Add effects in between.
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className="home-action"
                  onClick={() => void startNew('empty')}
                  data-testid="home-new-empty"
                >
                  <span className="home-action-icon" aria-hidden="true">
                    □
                  </span>
                  <span>
                    <span className="home-action-title">Empty canvas</span>
                    <span className="home-action-sub">Start from nothing at all.</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="home-action"
                  onClick={() => fileRef.current?.click()}
                  data-testid="home-open"
                >
                  <span className="home-action-icon" aria-hidden="true">
                    ↥
                  </span>
                  <span>
                    <span className="home-action-title">Open…</span>
                    <span className="home-action-sub">A patch you saved (.fxstudio file).</span>
                  </span>
                </button>
              </div>
              <OpenProjectInput
                inputRef={fileRef}
                testId="home-open-file"
                onOpened={() => useUi.setState({ home: false })}
              />
            </section>

            {RECIPES.length > 0 && (
              <section className="home-card" aria-labelledby="home-recipes-title" data-testid="home-recipes">
                <h2 id="home-recipes-title" className="home-h2">
                  Example pedals
                </h2>
                <p className="home-note">
                  Finished pedals to play with and change. Open one, press ▶ Play my pedal, then turn the
                  pots.
                </p>
                <ul className="home-recipes">
                  {RECIPES.map((r) => (
                    <li key={r.id} className="home-recipe" data-testid={`home-recipe-${r.id}`}>
                      <div className="home-recipe-head">
                        <h3 className="home-recipe-title">{r.title}</h3>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => void openExample(r)}
                          aria-label={`Open ${r.title}`}
                          title="Opens a copy as a new patch. Saving asks where to put it."
                          data-testid={`home-recipe-open-${r.id}`}
                        >
                          Open
                        </button>
                      </div>
                      <p className="home-recipe-summary">{r.summary}</p>
                      <RecipeControls recipe={r} testId={`home-recipe-controls-${r.id}`} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="home-card" aria-labelledby="home-recent-title">
              <h2 id="home-recent-title" className="home-h2">
                Recent patches
              </h2>
              {recent.length === 0 ? (
                <p className="home-empty" data-testid="home-recent-empty">
                  Patches you save or open show up here.
                </p>
              ) : (
                <ul className="home-recent" data-testid="home-recent">
                  {recent.map((r) => (
                    <li key={r.at}>
                      <button
                        type="button"
                        className="home-recent-item"
                        onClick={() => void openRecent(r)}
                        title={r.file ? `Opens the copy kept from ${r.file}` : undefined}
                      >
                        <span className="home-recent-name">{r.name}</span>
                        <span className="home-recent-meta">
                          {r.file ? `${fileLabel(r.file)} · ` : ''}
                          {when(r.at)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="home-recent-x"
                        aria-label={`Remove ${r.name} from the list`}
                        title="Remove from this list (the file itself stays)"
                        onClick={() => setRecent(removeRecent(r.at))}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {recent.length > 0 && (
                <p className="home-note">
                  A copy is kept on this computer each time you save or open a patch.
                </p>
              )}
            </section>

            <section className="home-card" aria-labelledby="home-help-title">
              <h2 id="home-help-title" className="home-h2">
                Help and settings
              </h2>
              <label className="home-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={learnMode === 'beginner'}
                  onChange={(e) => setLearn(e.target.checked ? 'beginner' : 'experienced')}
                  data-testid="home-learn-mode"
                />
                <span>
                  <span className="home-action-title">Learn mode</span>
                  <span className="home-action-sub">Guided lessons and extra explanations.</span>
                </span>
              </label>
              <div className="home-links">
                <button type="button" className="btn" onClick={() => void tour()} data-testid="home-tour">
                  Quick tour (1 min){progress.tour?.done ? ' ✓' : ''}
                </button>
                <button type="button" className="btn" onClick={onWelcomeAgain} data-testid="home-welcome">
                  Show the welcome again
                </button>
              </div>
            </section>
          </div>
        </div>

        <footer className="home-foot">
          <label>
            <input
              type="checkbox"
              checked={skipHome}
              onChange={(e) => {
                setSkipHome(e.target.checked);
                setStartScreen(e.target.checked ? 'editor' : 'home');
              }}
              data-testid="home-skip"
            />
            Next time, open straight to the editor (Home stays one click away, top left)
          </label>
          <span
            className="home-build"
            title="Which build of FXCore Studio this is. Mention it when you report a problem."
            data-testid="home-build"
          >
            {buildLabel()}
          </span>
        </footer>
      </div>
    </dialog>
  );
}
