import { useEffect, useMemo, useRef } from 'react';
import { patchStore, useCompiled, usePatch } from '../store/index.ts';
import { linesForNodes } from '../lib/code.ts';

export function CodePane() {
  const { asm, diagnostics } = useCompiled();
  const selected = usePatch((s) => s.selection.nodes);
  const hl = useMemo(() => new Set(linesForNodes(asm, selected)), [asm, selected]);
  const listRef = useRef<HTMLOListElement>(null);

  // Bring the first highlighted line into view when the selection changes.
  useEffect(() => {
    const first = listRef.current?.querySelector('.code-line.is-hl');
    first?.scrollIntoView?.({ block: 'nearest' });
  }, [hl]);

  return (
    <div className="code-pane">
      <p className="pane-hint">
        This is the program the chip will run, generated from your blocks. Click a line to find the block that
        made it.
      </p>
      {diagnostics.length > 0 && (
        <ul className="diagnostics">
          {diagnostics.map((d, i) => (
            <li key={i} className={`diag diag-${d.severity}`}>
              {d.message}
            </li>
          ))}
        </ul>
      )}
      <ol className="code" ref={listRef} aria-label="Generated assembly" data-testid="code">
        {asm.lines.map((l, i) => {
          const origin = l.origin;
          const cls = `code-line${hl.has(i) ? ' is-hl' : ''}${origin ? ' has-origin' : ''}`;
          return (
            <li
              key={i}
              className={cls}
              data-node={origin?.nodeId}
              onClick={origin ? () => patchStore.getState().setSelection([origin.nodeId]) : undefined}
              title={origin ? `From block ${origin.nodeId}` : undefined}
            >
              <span className="code-ln" aria-hidden="true">
                {i + 1}
              </span>
              <code>{l.text}</code>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
