/**
 * "Has the patch changed since it was last saved, opened or loaded?" A `load()` of the patch store (opening a
 * file, a lesson's patch, a new patch) is a clean point; so is a save.
 */
import type { StoreApi } from 'zustand/vanilla';
import type { PatchState } from '../store/patchStore.ts';

const keyOf = (s: Pick<PatchState, 'graph' | 'snapshots'>) => JSON.stringify([s.graph, s.snapshots]);

export interface UnsavedTracker {
  /** True when the canvas holds work that would be lost if something replaced it. */
  hasUnsavedChanges(): boolean;
  markClean(): void;
}

export function createUnsavedTracker(store: StoreApi<PatchState>): UnsavedTracker {
  let clean = keyOf(store.getState());
  store.subscribe((s, prev) => {
    if (s.loadSeq !== prev.loadSeq) clean = keyOf(s);
  });
  return {
    hasUnsavedChanges() {
      const s = store.getState();
      // An empty canvas has nothing worth keeping, whatever it held before.
      if (s.graph.nodes.length === 0 && s.snapshots.length === 0) return false;
      return keyOf(s) !== clean;
    },
    markClean() {
      clean = keyOf(store.getState());
    },
  };
}
