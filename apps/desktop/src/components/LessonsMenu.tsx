import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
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

  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  /** Move focus within the open menu (arrow keys, Home, End). */
  const focusItem = (to: 'next' | 'prev' | 'first' | 'last') => {
    const all = items();
    if (all.length === 0) return;
    const i = all.indexOf(document.activeElement as HTMLElement);
    const n = all.length;
    const k =
      to === 'first' ? 0 : to === 'last' ? n - 1 : to === 'next' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1;
    all[k]?.focus();
  };
  // Focus the first item when the menu opens from the keyboard (arrow key on the button).
  const [focusFirst, setFocusFirst] = useState<'first' | 'last' | null>(null);
  useEffect(() => {
    if (open && focusFirst) {
      focusItem(focusFirst);
      setFocusFirst(null);
    }
  }, [open, focusFirst]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setFocusFirst(e.key === 'ArrowDown' ? 'first' : 'last');
      } else focusItem(e.key === 'ArrowDown' ? 'next' : 'prev');
    } else if (open && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      focusItem(e.key === 'Home' ? 'first' : 'last');
    }
  };

  return (
    <div
      className="menu"
      ref={ref}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        // Tabbing out of the menu closes it. (No new focus = a click somewhere, which the mousedown handler
        // sees; some browsers don't focus a clicked button, so that case must not close the menu here.)
        const to = e.relatedTarget as Node | null;
        if (open && to && !ref.current?.contains(to)) setOpen(false);
      }}
    >
      <button
        ref={button}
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
