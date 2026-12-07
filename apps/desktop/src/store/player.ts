import { create } from 'zustand';
import type { Meter, ProgramImage } from '@fxstudio/contracts';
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
  /** Is the patch playing (the Simulator tab's transport)? */
  running: boolean;
  /** The last output meter reading while the patch plays (before any A/B trim). */
  meter: Meter | null;
  /** Play/stop the patch from anywhere (the Simulator tab registers these). */
  play: (() => Promise<void>) | null;
  stop: (() => Promise<void>) | null;
  /**
   * Dev/test only (set through `window.__fxstudio` in dev builds): play this program instead of the patch's,
   * e.g. a hand-written one that lights the LEDs before any block can.
   */
  override: ProgramImage | null;
  claim(o: PlayerOwner): void;
  release(o: PlayerOwner): void;
  setSourceKey(k: string): void;
}>()((set, get) => ({
  owner: null,
  sourceKey: DEFAULT_SOURCE_KEY,
  running: false,
  meter: null,
  play: null,
  stop: null,
  override: null,
  claim: (owner) => set({ owner }),
  release: (o) => {
    if (get().owner === o) set({ owner: null });
  },
  setSourceKey: (sourceKey) => set({ sourceKey }),
}));
