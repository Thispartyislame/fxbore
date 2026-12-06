import { useState } from 'react';
import { lessonById } from '../lessons/content.ts';
import { lessonReplacesPatch, openLessonById } from '../lessons/index.ts';

/**
 * "Learn why" link on a problem message (Diagnostic.lessonRef): opens the lesson that explains it. If the
 * lesson would replace the blocks on the canvas, it asks first, in the app (no native dialog).
 */
export function LearnWhy({ lessonRef, onOpen }: { lessonRef: string | undefined; onOpen?: () => void }) {
  const [asking, setAsking] = useState(false);
  const lesson = lessonRef ? lessonById(lessonRef) : undefined;
  if (!lesson) return null;
  const open = () => {
    setAsking(false);
    if (openLessonById(lesson.id)) onOpen?.();
  };
  if (asking) {
    return (
      <span
        className="learn-why-confirm"
        role="group"
        aria-label="Open lesson?"
        data-testid="learn-why-confirm"
      >
        <span>
          The lesson &ldquo;{lesson.title}&rdquo; starts with its own blocks and replaces what is on your
          canvas. Save first if you want to keep your pedal.
        </span>
        <button type="button" className="btn btn-small" onClick={open} data-testid="learn-why-open">
          Open the lesson
        </button>
        <button type="button" className="btn btn-small" onClick={() => setAsking(false)}>
          Not now
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="btn-link learn-why"
      onClick={() => (lessonReplacesPatch(lesson.id) ? setAsking(true) : open())}
      title={`Opens the lesson "${lesson.title}"`}
      data-testid="learn-why"
      data-lesson={lesson.id}
    >
      Learn why
    </button>
  );
}
