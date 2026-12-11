/**
 * Project actions shared by the top bar and the Home screen: save, open, new patch, and the "Save first?"
 * question asked before anything replaces a patch with unsaved changes.
 */
import { create } from 'zustand';
import type { PatchGraph } from '@fxstudio/contracts';
import { blocks, loadProject, ProjectLoadError, projectFromGraph, saveProject } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { emptyGraph } from '../store/patchStore.ts';
import { useNotice } from '../store/notice.ts';
import { useUi } from '../store/ui.ts';
import { useControls } from '../store/controls.ts';
import { saveNotice, saveUserFile } from './saveFile.ts';
import { addRecent, type RecentProject } from './recent.ts';
import { createUnsavedTracker } from './unsaved.ts';
import { recipeProjectText, useOpenedRecipe, type Recipe } from './recipes.ts';
import { leaveLesson } from '../lessons/index.ts';

export const unsaved = createUnsavedTracker(patchStore);

// Read-only belongs to the file it came from: any other patch that replaces the canvas (a lesson, the tour, a
// new patch) can be saved again. `openProjectText` sets it back to the file's own value right after loading.
patchStore.subscribe((s, prev) => {
  if (s.loadSeq !== prev.loadSeq && useUi.getState().readOnly) useUi.setState({ readOnly: false });
});

/** Why Save is off for a file from a newer version of the app (top bar, "Save first?" and the notice). */
export const READ_ONLY_SAVE =
  "This file was made by a newer version of FXCore Studio, so it can't be saved here: saving would throw away the parts this version doesn't understand.";

type Viewport = { x: number; y: number; zoom: number };
let getViewport: () => Viewport = () => ({ x: 0, y: 0, zoom: 1 });
let setViewport: (v: Viewport) => void = () => undefined;

/** The canvas registers how to read and set its view (React Flow lives inside a component). */
export function registerViewport(get: () => Viewport, set: (v: Viewport) => void): void {
  getViewport = get;
  setViewport = set;
}

/**
 * Save the patch as a `.fxstudio` file (the OS "Save as…" dialog in the desktop app, a download in a browser).
 * Returns true when the file was written, false when the user cancelled or it failed.
 */
export async function saveCurrentProject(): Promise<boolean> {
  if (useUi.getState().readOnly) {
    // Saving here would write an older file over one made by a newer version, and lose what it added.
    useNotice.getState().show({ severity: 'warning', message: READ_ONLY_SAVE });
    return false;
  }
  const { graph: g, snapshots } = patchStore.getState();
  const text = saveProject(projectFromGraph(g, getViewport(), snapshots));
  const outcome = await saveUserFile('project', g.globals.programName, text);
  const said = saveNotice(outcome);
  if (said) useNotice.getState().show(said);
  if (outcome.how === 'native' || outcome.how === 'download') {
    unsaved.markClean();
    addRecent({
      name: g.globals.programName,
      file: outcome.how === 'native' ? outcome.path : outcome.fileName,
      at: Date.now(),
      text,
    });
    return true;
  }
  return false;
}

/**
 * Open `.fxstudio` text (a picked file, a recent copy or an example pedal). Shows why if it can't. Returns
 * true when opened. `recent: false` keeps it off the Recent list (example pedals are always on Home anyway).
 */
export function openProjectText(text: string, file?: string, opts: { recent?: boolean } = {}): boolean {
  const notice = useNotice.getState().show;
  try {
    const r = loadProject(text);
    // A running lesson ends here: its "Reset step" or "Show me" would otherwise replace the file just opened.
    leaveLesson();
    patchStore.getState().load(r.project.patch, r.project.snapshots ?? []);
    useControls.getState().resetControls();
    useUi.setState({ readOnly: r.readOnly });
    setViewport(r.project.ui?.viewport ?? { x: 0, y: 0, zoom: 1 });
    if (opts.recent !== false) {
      const entry: RecentProject = { name: r.project.patch.globals.programName, at: Date.now(), text };
      if (file) entry.file = file;
      addRecent(entry);
    }
    const missing = r.project.patch.nodes.filter((n) => !blocks.get(n.type)).length;
    const first = r.diagnostics[0];
    if (missing > 0)
      notice({
        severity: 'warning',
        message:
          missing === 1
            ? "This patch has a block this version of FXCore Studio doesn't know, so it can't play. Click the block to remove it."
            : `This patch has ${missing} blocks this version of FXCore Studio doesn't know, so it can't play. Click each one to remove it.`,
      });
    else if (first) notice(first);
    return true;
  } catch (e) {
    if (e instanceof ProjectLoadError) notice(e.diagnostic);
    else notice({ severity: 'error', message: "That file couldn't be opened.", detail: String(e) });
    return false;
  }
}

/**
 * Open an example pedal as a new, unsaved patch: no file behind it, so Save always asks where to put it and
 * the bundled copy is never written to. Returns true when opened.
 */
export function openRecipe(r: Recipe): boolean {
  const text = recipeProjectText(r);
  if (text === undefined || !openProjectText(text, undefined, { recent: false })) return false;
  useOpenedRecipe.setState({ id: r.id, loadSeq: patchStore.getState().loadSeq });
  return true;
}

export type NewPatchKind = 'empty' | 'thru';

/** Input → Output, both sides wired: sound goes straight through, ready for effects in between. */
function thruGraph(): PatchGraph {
  const s = patchStore.getState();
  s.load(emptyGraph());
  const i = s.addNode('io.input', { x: 40, y: 160 });
  const o = patchStore.getState().addNode('io.output', { x: 600, y: 160 });
  patchStore.getState().connect({ node: i, port: 'l' }, { node: o, port: 'l' });
  patchStore.getState().connect({ node: i, port: 'r' }, { node: o, port: 'r' });
  return patchStore.getState().graph;
}

/** Replace the canvas with a new patch (no undo history, nothing unsaved). */
export function newPatch(kind: NewPatchKind): void {
  const g = kind === 'thru' ? thruGraph() : emptyGraph();
  patchStore.getState().load(g);
  useControls.getState().resetControls();
  useUi.setState({ readOnly: false });
}

export type SaveFirstChoice = 'save' | 'discard' | 'cancel';

/** The "Save first?" question: open while a promise waits for the answer. */
export const useSaveFirst = create<{
  /** What is about to replace the patch, in words ("open another patch"). Null when closed. */
  what: string | null;
  answer: ((c: SaveFirstChoice) => void) | null;
}>()(() => ({ what: null, answer: null }));

function askSaveFirst(what: string): Promise<SaveFirstChoice> {
  return new Promise((resolve) => {
    useSaveFirst.setState({
      what,
      answer: (c) => {
        useSaveFirst.setState({ what: null, answer: null });
        resolve(c);
      },
    });
  });
}

/**
 * Call before anything replaces the patch. With unsaved changes it asks "Save first?" (Save / Don't save /
 * Cancel). True: go ahead. False: leave everything as it is (cancelled, or the save didn't happen).
 */
export async function confirmReplace(what: string): Promise<boolean> {
  if (!unsaved.hasUnsavedChanges()) return true;
  const c = await askSaveFirst(what);
  if (c === 'cancel') return false;
  if (c === 'discard') return true;
  return saveCurrentProject();
}
