import { create } from 'zustand';
import type { Meter, ProgramImage } from '@fxstudio/contracts';
import { DEFAULT_SOURCE_KEY } from '../lib/sources.ts';

/**
 * Who is using the simulator's (single, shared) audio engine: "Play my pedal" (top bar) playing your patch,
 * or a block's "Preview this block" demo. Starting one stops the other, so you never hear two programs fighting.
 */
export type PlayerOwner = 'patch' | 'hearit';

export const usePlayer = create<{
  owner: PlayerOwner | null;
  /** What "Play my pedal" plays into your patch (`clip:<id>` or `test:<signal>`, see lib/sources.ts). */
  sourceKey: string;
  /** Is the patch playing ("Play my pedal" in the top bar)? */
  running: boolean;
  /** Why the simulator can't play (a plain-language message), or null. */
  error: string | null;
  /** Digest of the program loaded into the engine (null until the first Play). */
  loadedDigest: string | null;
  /** Sample rate of the engine's AudioContext (null until the first Play). */
  engineRate: number | null;
  /** The A/B trim applied to what reaches the speakers while playing, in dB. */
  trimDb: number;
  /** The last output meter reading while the patch plays (before any A/B trim). */
  meter: Meter | null;
  /** Play/stop the patch from anywhere (the top bar's "Play my pedal" registers these). */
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
  error: null,
  loadedDigest: null,
  engineRate: null,
  trimDb: 0,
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
