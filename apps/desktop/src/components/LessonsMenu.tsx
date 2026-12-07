import { useEffect, useRef, useState } from 'react';
import { LESSONS } from '../lessons/content.ts';
import { startLesson, startTour, useLesson } from '../lessons/index.ts';
import { confirmReplace } from '../lib/project.ts';
import type { LessonScript } from '@fxstudio/contracts';

/** Lessons bring their own patch: unsaved work is asked about first. */
async function openLesson(l: LessonScript, step = 0) {
  if (l.startPatch && !(await confirmReplace('start this lesson'))) return;
  startLesson(l, step);
}

export function LessonsMenu() {
  const [open, setOpen] = useState(false);
  const progress = useLesson((s) => s.progress);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen(!open)}
        data-tour="lessons-menu"
        data-testid="lessons-menu"
      >
        Lessons
      </button>
      {open && (
        <ul className="menu-list" role="menu">
          {LESSONS.map((l) => {
            const p = progress[l.id];
            const status = p?.done ? '✓ Done' : p ? `Step ${p.step + 1} of ${l.steps.length}` : 'New';
            return (
              <li key={l.id} role="none">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid={`lesson-${l.id}`}
                  onClick={() => {
                    setOpen(false);
                    void openLesson(l);
                  }}
                >
                  <span>{l.title}</span>
                  <span className="menu-meta">{status}</span>
                </button>
                {p && !p.done && p.step > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item menu-sub"
                    onClick={() => {
                      setOpen(false);
                      void openLesson(l, p.step);
                    }}
                  >
                    Continue from step {p.step + 1}
                  </button>
                )}
              </li>
            );
          })}
          <li role="none">
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setOpen(false);
                void confirmReplace('take the tour').then((ok) => ok && startTour());
              }}
            >
              <span>Quick tour of the app</span>
              <span className="menu-meta">{progress.tour?.done ? '✓ Done' : '1 min'}</span>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
