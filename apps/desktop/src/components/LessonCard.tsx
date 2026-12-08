import { Fragment } from 'react';
import { GlossaryPieces, linkAll } from './Glossary.tsx';
import { lessonStore, useLesson } from '../lessons/index.ts';
import { parseParagraphs, type Inline } from '../lessons/markdown.ts';

function Runs({ runs }: { runs: Inline[] }) {
  // Each glossary word links once per paragraph, including inside **bold** and *italic*.
  const linked = linkAll(runs.map((r) => (r.kind === 'code' ? '' : r.text)));
  return (
    <>
      {runs.map((r, i) => (
        <Fragment key={i}>
          {r.kind === 'strong' ? (
            <strong>
              <GlossaryPieces pieces={linked[i]!} />
            </strong>
          ) : r.kind === 'em' ? (
            <em>
              <GlossaryPieces pieces={linked[i]!} />
            </em>
          ) : r.kind === 'code' ? (
            <code>{r.text}</code>
          ) : (
            <GlossaryPieces pieces={linked[i]!} />
          )}
        </Fragment>
      ))}
    </>
  );
}

/** The lesson/tour step card that floats over the canvas. */
export function LessonCard() {
  const active = useLesson((s) => s.active);
  const stepIndex = useLesson((s) => s.stepIndex);
  const hintLevel = useLesson((s) => s.hintLevel);
  const goalMet = useLesson((s) => s.goalMet);
  const finished = useLesson((s) => s.finished);
  const problems = useLesson((s) => s.problems);
  if (!active) return null;
  const L = lessonStore.getState();
  const { script, sections, kind } = active;
  const step = script.steps[stepIndex];
  const total = script.steps.length;
  const isTour = kind === 'tour';
  const last = stepIndex === total - 1;

  const hints = (step?.hints ?? ['', '']).filter((h) => h.trim());
  // Once a step with a goal is done, the card compacts: the hints and their buttons go away.
  const met = !!step?.goal && goalMet;
  const canHint = !isTour && !met && hintLevel < 2 && hintLevel < hints.length;
  const canShowMe =
    !isTour && !met && !!step?.solution && hintLevel >= Math.min(2, hints.length) && hintLevel < 3;

  return (
    <aside className="lesson-card" aria-label={isTour ? 'Tour' : 'Lesson'} data-testid="lesson-card">
      <header className="lesson-head">
        <div>
          <p className="lesson-kicker">{isTour ? 'Tour' : `Lesson · Unit ${script.unit}`}</p>
          <h2 className="lesson-title">{script.title}</h2>
        </div>
        <button
          type="button"
          className="toast-close"
          onClick={() => L.exit()}
          aria-label={isTour ? 'Close the tour' : 'Close the lesson'}
          data-testid="lesson-close"
        >
          ×
        </button>
      </header>

      {problems.length > 0 && (
        <ul className="lesson-problems" data-testid="lesson-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      {finished ? (
        <div className="lesson-body">
          <p data-testid="lesson-finished">
            {isTour ? 'Tour finished. Have fun building!' : 'Lesson complete! Your progress is saved.'}
          </p>
          <div className="lesson-actions">
            <button type="button" className="btn btn-primary" onClick={() => L.exit()}>
              Close
            </button>
          </div>
        </div>
      ) : (
        step && (
          <>
            <p className="lesson-progress" data-testid="lesson-step">
              Step {stepIndex + 1} of {total}
            </p>
            <div className="lesson-body" data-step={step.id}>
              {parseParagraphs(sections[step.textRef] ?? '').map((p, i) => (
                <p key={i}>
                  <Runs runs={p} />
                </p>
              ))}
            </div>
            {/*
              The step's own text says what to do. The lesson data has no separate task line, so nothing is
              shown until the goal is met (no filler). The live region is always there so "met" is announced.
            */}
            <div aria-live="polite" className="lesson-goal-live">
              {met && (
                <p className="lesson-goal is-met" data-testid="lesson-goal">
                  ✓ Nice! Press Next.
                </p>
              )}
            </div>
            {!met && hintLevel > 0 && hints.length > 0 && (
              <ul className="lesson-hints" data-testid="lesson-hints">
                {hints.slice(0, Math.min(hintLevel, 2)).map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
                {hintLevel === 3 && <li>Done for you. Have a look at what changed.</li>}
              </ul>
            )}
            <div className="lesson-actions">
              {canHint && (
                <button type="button" className="btn" onClick={() => L.hint()} data-testid="lesson-hint">
                  {hintLevel === 0 ? 'Hint' : 'Stronger hint'}
                </button>
              )}
              {canShowMe && (
                <button type="button" className="btn" onClick={() => L.showMe()} data-testid="lesson-showme">
                  Show me
                </button>
              )}
              {!isTour && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => L.resetStep()}
                  data-testid="lesson-reset"
                >
                  Reset step
                </button>
              )}
              <span className="spacer" />
              {!isTour && !last && !met && (
                <button type="button" className="btn" onClick={() => L.skip()} data-testid="lesson-skip">
                  Skip
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => L.next()}
                disabled={!goalMet}
                aria-disabled={!goalMet}
                title={goalMet ? undefined : 'Next turns on once you have done this step.'}
                data-testid="lesson-next"
              >
                {last ? 'Finish' : 'Next'}
              </button>
            </div>
          </>
        )
      )}
    </aside>
  );
}
