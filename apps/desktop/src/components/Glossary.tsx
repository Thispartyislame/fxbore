import { useId, useState, type ReactNode } from 'react';
import { linkTerms, termById, type Piece } from '../lib/glossary.ts';
import { lessonById } from '../lessons/content.ts';
import { startLesson } from '../lessons/index.ts';

/** A glossary word: dotted underline; hover, focus or click shows what it means. Escape closes it. */
export function Term({ id, children }: { id: string; children: ReactNode }) {
  const t = termById(id);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const popId = useId();
  if (!t) return <>{children}</>;
  const lesson = t.lesson ? lessonById(t.lesson) : undefined;
  const show = open || pinned;
  return (
    <span className="term-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="term"
        aria-expanded={show}
        aria-controls={popId}
        aria-describedby={show ? popId : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setPinned(false);
        }}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((p) => !p);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            setPinned(false);
          }
        }}
        data-testid={`term-${id}`}
      >
        {children}
      </button>
      {show && (
        <span className="term-pop" role="tooltip" id={popId} data-testid="term-pop">
          <strong>{t.term}</strong> {t.short}
          {lesson && (
            <button
              type="button"
              className="btn-link term-lesson"
              // Keep focus on the word until the click lands, so the popover doesn't vanish first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => startLesson(lesson)}
            >
              Lesson: {lesson.title}
            </button>
          )}
        </span>
      )}
    </span>
  );
}

/** Text already split by `linkTerms`, with glossary words as popovers. */
export function GlossaryPieces({ pieces }: { pieces: Piece[] }) {
  return (
    <>
      {pieces.map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <Term key={i} id={p.termId}>
            {p.text}
          </Term>
        ),
      )}
    </>
  );
}

/** Plain text with glossary words turned into popovers (each word once per text). Pure: safe to render twice. */
export function GlossaryText({ text }: { text: string }) {
  return <GlossaryPieces pieces={linkTerms(text)} />;
}

/**
 * Split several texts (e.g. the runs of one paragraph) so each glossary word links only once across all of them.
 */
export function linkAll(texts: string[]): Piece[][] {
  const seen = new Set<string>();
  return texts.map((t) => {
    const pieces = linkTerms(t, seen);
    for (const p of pieces) if (typeof p !== 'string') seen.add(p.termId);
    return pieces;
  });
}
