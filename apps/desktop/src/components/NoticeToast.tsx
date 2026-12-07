import { useEffect } from 'react';
import { GlossaryText } from './Glossary.tsx';
import { useNotice } from '../store/notice.ts';
import { LearnWhy } from './LearnWhy.tsx';

export function NoticeToast() {
  const notice = useNotice((s) => s.current);
  const dismiss = useNotice((s) => s.dismiss);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismiss, 9000);
    return () => clearTimeout(t);
  }, [notice, dismiss]);

  return (
    <div className="toast-region" role="status" aria-live="polite">
      {notice && (
        <div className={`toast toast-${notice.severity}`} data-testid="notice">
          <p>
            <GlossaryText text={notice.message} />
          </p>
          <LearnWhy lessonRef={notice.lessonRef} onOpen={dismiss} />
          {notice.detail && (
            <details>
              <summary>Technical detail</summary>
              <p className="mono">{notice.detail}</p>
            </details>
          )}
          <button type="button" className="toast-close" onClick={dismiss} aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
