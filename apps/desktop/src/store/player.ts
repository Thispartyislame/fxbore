import { create } from 'zustand';

/**
 * Who is using the simulator's (single, shared) audio engine: the Simulator tab playing your patch, or a
 * block's "Hear it" demo. Starting one stops the other, so you never hear two programs fighting.
 */
export type PlayerOwner = 'patch' | 'hearit';

export const usePlayer = create<{
  owner: PlayerOwner | null;
  claim(o: PlayerOwner): void;
  release(o: PlayerOwner): void;
}>()((set, get) => ({
  owner: null,
  claim: (owner) => set({ owner }),
  release: (o) => {
    if (get().owner === o) set({ owner: null });
  },
}));
