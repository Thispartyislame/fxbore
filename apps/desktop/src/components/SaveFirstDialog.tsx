import { useEffect, useRef } from 'react';
import { usePatch } from '../store/index.ts';
import { useSaveFirst } from '../lib/project.ts';

/** "Save first?" before something replaces a patch with unsaved changes: Save / Don't save / Cancel. */
export function SaveFirstDialog() {
  const what = useSaveFirst((s) => s.what);
  const answer = useSaveFirst((s) => s.answer);
  const name = usePatch((s) => s.graph.globals.programName);
  const ref = useRef<HTMLDialogElement>(null);
  const open = what !== null;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="save-first"
      aria-labelledby="save-first-title"
      aria-describedby="save-first-text"
      onCancel={(e) => {
        // Esc = Cancel: nothing changes.
        e.preventDefault();
        answer?.('cancel');
      }}
      data-testid="save-first"
    >
      <h2 id="save-first-title">Save your patch first?</h2>
      <p id="save-first-text">
        &ldquo;{name}&rdquo; has changes you haven&rsquo;t saved. If you {what ?? 'go on'} without saving,
        those changes are lost.
      </p>
      <div className="save-first-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => answer?.('save')}
          data-testid="save-first-save"
          autoFocus
        >
          Save
        </button>
        <button
          type="button"
          className="btn btn-danger-quiet"
          onClick={() => answer?.('discard')}
          data-testid="save-first-discard"
        >
          Don&rsquo;t save
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="btn"
          onClick={() => answer?.('cancel')}
          data-testid="save-first-cancel"
        >
          Cancel
        </button>
      </div>
    </dialog>
  );
}
