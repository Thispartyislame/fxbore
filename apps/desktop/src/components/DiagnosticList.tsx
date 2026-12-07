import type { Diagnostic } from '@fxstudio/contracts';
import { GlossaryText } from './Glossary.tsx';
import { patchStore } from '../store/index.ts';
import { ownerOf } from '../services.ts';
import { LearnWhy } from './LearnWhy.tsx';

/** Problems in plain words first; the expert detail is one click deeper. */
export function DiagnosticList({ diagnostics, testId }: { diagnostics: Diagnostic[]; testId: string }) {
  if (diagnostics.length === 0) return null;
  return (
    <ul className="diagnostics" data-testid={testId}>
      {diagnostics.map((d, i) => {
        const node = d.nodeId ? ownerOf(d.nodeId) : undefined;
        return (
          <li key={i} className={`diag diag-${d.severity}`} data-code={d.code}>
            <span className="diag-message">
              <GlossaryText text={d.message} />
            </span>
            {node && (
              <button
                type="button"
                className="btn-link diag-show"
                onClick={() => patchStore.getState().setSelection([node])}
              >
                Show block
              </button>
            )}
            <LearnWhy lessonRef={d.lessonRef} />
            {d.detail && (
              <details className="diag-detail">
                <summary>Technical detail</summary>
                <code>{d.detail}</code>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}
