/** Going to the Home screen and back. */
import { leaveLesson, resumeLeftLesson } from '../lessons/index.ts';
import { usePlayer } from '../store/player.ts';
import { useUi } from '../store/ui.ts';
import { patchStore } from '../store/index.ts';

/**
 * Show Home. A running lesson is left cleanly (progress is saved at every step) and remembered, so "Back to
 * the editor" or its Continue button picks it up where it was. The simulator stops: Home covers its controls.
 */
export function openHome(): void {
  if (useUi.getState().home) return;
  leaveLesson();
  // Nothing stays selected behind Home, so no key can act on a block the user can't see.
  if (patchStore.getState().selection.nodes.length || patchStore.getState().selection.edges.length)
    patchStore.getState().setSelection([]);
  const p = usePlayer.getState();
  if (p.running) void p.stop?.();
  useUi.setState({ home: true });
}

/** Back to the editor, exactly as it was (a lesson left by going Home resumes at its step). */
export function closeHome(): void {
  useUi.setState({ home: false });
  resumeLeftLesson();
}
