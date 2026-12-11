import { useEffect } from 'react';
import { patchStore } from '../store/index.ts';
import { modalOpen } from './modal.ts';

export type HistoryAction = 'undo' | 'redo' | 'selectAll' | null;

/** Pure key mapping: Ctrl/Cmd+Z = undo, Shift+Ctrl/Cmd+Z or Ctrl+Y = redo, Ctrl/Cmd+A = select all. */
export function historyActionFor(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
): HistoryAction {
  if (!(e.ctrlKey || e.metaKey)) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && e.ctrlKey && !e.shiftKey) return 'redo';
  if (k === 'a' && !e.shiftKey) return 'selectAll';
  return null;
}

/** Text fields keep their own native undo. */
function isTextField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t.tagName === 'TEXTAREA') return true;
  if (t.tagName !== 'INPUT') return false;
  const type = (t as HTMLInputElement).type;
  return !['range', 'checkbox', 'radio', 'button'].includes(type);
}

export function useUndoShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = historyActionFor(e);
      // Nothing behind Home or another modal dialog is edited (the dialog's own text fields keep their undo).
      if (!a || isTextField(e.target) || modalOpen()) return;
      e.preventDefault();
      const st = patchStore.getState();
      if (a === 'undo') st.undo();
      else if (a === 'redo') st.redo();
      else
        st.setSelection(
          st.graph.nodes.map((n) => n.id),
          st.graph.edges.map((e) => e.id),
        );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
