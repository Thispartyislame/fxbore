import { useEffect, useRef } from 'react';
import type { LearnMode } from '../lib/learnMode.ts';

/** First-launch question (also shown again from Home). Beginners go to Lesson 1, experienced users get the tour. */
export function WelcomeDialog({
  open,
  onChoose,
  onDismiss,
}: {
  open: boolean;
  onChoose: (m: LearnMode) => void;
  onDismiss?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="welcome"
      aria-labelledby="welcome-title"
      onCancel={(e) => {
        // Esc = "ask me later": close without remembering an answer.
        e.preventDefault();
        ref.current?.close();
        onDismiss?.();
      }}
      data-testid="welcome"
    >
      <h2 id="welcome-title">Welcome to FXCore Studio</h2>
      <p>
        Here you design your own guitar effects pedal by connecting blocks, then hear it and put it on a real
        chip.
      </p>
      <p className="welcome-q">Have you built effects before?</p>
      <div className="welcome-choices">
        <button type="button" className="choice" onClick={() => onChoose('beginner')} autoFocus>
          <span className="choice-title">No, I’m new to this</span>
          <span className="choice-sub">We’ll guide you step by step. No experience needed.</span>
        </button>
        <button type="button" className="choice" onClick={() => onChoose('experienced')}>
          <span className="choice-title">Yes, I have</span>
          <span className="choice-sub">Start with an empty canvas. Help is always one click away.</span>
        </button>
      </div>
      <p className="welcome-foot">You can switch Learn mode on or off any time from the top bar.</p>
    </dialog>
  );
}
