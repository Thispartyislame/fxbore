import { create } from 'zustand';
import { DEFAULT_SOURCE_KEY } from '../lib/sources.ts';

/**
 * Who is using the simulator's (single, shared) audio engine: the Simulator tab playing your patch, or a
 * block's "Hear it" demo. Starting one stops the other, so you never hear two programs fighting.
 */
export type PlayerOwner = 'patch' | 'hearit';

export const usePlayer = create<{
  owner: PlayerOwner | null;
  /** What the Simulator tab plays into your patch (`clip:<id>` or `test:<signal>`, see lib/sources.ts). */
  sourceKey: string;
  claim(o: PlayerOwner): void;
  release(o: PlayerOwner): void;
  setSourceKey(k: string): void;
}>()((set, get) => ({
  owner: null,
  sourceKey: DEFAULT_SOURCE_KEY,
  claim: (owner) => set({ owner }),
  release: (o) => {
    if (get().owner === o) set({ owner: null });
  },
  setSourceKey: (sourceKey) => set({ sourceKey }),
}));
