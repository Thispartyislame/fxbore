/**
 * A/B compare (brief §4.4): two versions of the patch, A and B, played one at a time on the simulator. Each side
 * is what's on the canvas now, a saved snapshot of its settings, or another patch file. Level-matched: both are
 * measured on the emulator and the louder one is turned down by the difference (the trim is shown).
 */
import { create } from 'zustand';
import { produce } from 'immer';
import type { PatchGraph, Snapshot } from '@fxstudio/contracts';
import { applySnapshotParams } from './patchStore.ts';

export type AbSide = 'a' | 'b';
/** `now` (the canvas), `snap:<id>` (a snapshot's settings on the canvas' patch) or `file` (another patch). */
export type AbChoice = string;

export interface OtherPatch {
  name: string;
  graph: PatchGraph;
}

export interface LevelMatch {
  /** Inputs the match was measured with, so the UI can tell when it is out of date. */
  key: string;
  loudnessDb: { a: number; b: number };
  trimDb: { a: number; b: number };
  clipped: { a: boolean; b: boolean };
}

export const useAb = create<{
  on: boolean;
  side: AbSide;
  a: AbChoice;
  b: AbChoice;
  other: OtherPatch | null;
  matchLevels: boolean;
  match: LevelMatch | null;
  /** "measuring", or why a match couldn't be made. */
  matchStatus: 'idle' | 'measuring' | 'error';
  matchError: string | null;
  setOn(on: boolean): void;
  setSide(s: AbSide): void;
  setChoice(side: AbSide, c: AbChoice): void;
  setOther(o: OtherPatch | null): void;
  setMatchLevels(on: boolean): void;
  setMatch(m: LevelMatch | null, status?: 'idle' | 'measuring' | 'error', error?: string | null): void;
}>()((set) => ({
  on: false,
  side: 'a',
  a: 'now',
  b: 'now',
  other: null,
  matchLevels: true,
  match: null,
  matchStatus: 'idle',
  matchError: null,
  setOn: (on) => set({ on }),
  setSide: (side) => set({ side }),
  setChoice: (side, c) => set(side === 'a' ? { a: c } : { b: c }),
  setOther: (other) => set({ other }),
  setMatchLevels: (matchLevels) => set({ matchLevels }),
  setMatch: (match, matchStatus = 'idle', matchError = null) => set({ match, matchStatus, matchError }),
}));

const derived = new WeakMap<PatchGraph, WeakMap<Snapshot, PatchGraph>>();

/** The patch with a snapshot's settings applied. Cached per (graph, snapshot), so compiles are cached too. */
export function graphWithSnapshot(g: PatchGraph, snap: Snapshot): PatchGraph {
  let m = derived.get(g);
  if (!m) derived.set(g, (m = new WeakMap()));
  let out = m.get(snap);
  if (!out) {
    out = produce(g, (d) => applySnapshotParams(d, snap.params));
    m.set(snap, out);
  }
  return out;
}

/** The patch a side plays, or null if its choice no longer exists (a deleted snapshot, no file loaded). */
export function graphForChoice(
  c: AbChoice,
  g: PatchGraph,
  snapshots: readonly Snapshot[],
  other: OtherPatch | null,
): PatchGraph | null {
  if (c === 'now') return g;
  if (c === 'file') return other?.graph ?? null;
  if (c.startsWith('snap:')) {
    const s = snapshots.find((x) => x.id === c.slice(5));
    return s ? graphWithSnapshot(g, s) : null;
  }
  return null;
}

/** A short name for a choice, for buttons and messages. */
export function choiceName(c: AbChoice, snapshots: readonly Snapshot[], other: OtherPatch | null): string {
  if (c === 'now') return 'Now (the canvas)';
  if (c === 'file') return other ? `File: ${other.name}` : 'Another patch file';
  const s = snapshots.find((x) => x.id === c.slice(5));
  return s ? s.name : 'Deleted snapshot';
}
