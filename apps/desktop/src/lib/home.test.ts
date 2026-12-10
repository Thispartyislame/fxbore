import { describe, expect, it } from 'vitest';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { createPatchStore, emptyGraph } from '../store/patchStore.ts';
import { addRecent, fileLabel, listRecent, RECENT_MAX, RECENT_MAX_CHARS, removeRecent } from './recent.ts';
import { getStartScreen, setStartScreen } from './startScreen.ts';
import { createUnsavedTracker } from './unsaved.ts';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

describe('recent patches', () => {
  it('newest first, one entry per file, at most RECENT_MAX', () => {
    const st = memory();
    addRecent({ name: 'A', file: 'C:\\pedals\\a.fxstudio', at: 1, text: '{}' }, st);
    addRecent({ name: 'B', file: 'b.fxstudio', at: 2, text: '{}' }, st);
    addRecent({ name: 'A again', file: 'C:\\pedals\\a.fxstudio', at: 3, text: '{}' }, st);
    expect(listRecent(st).map((e) => e.name)).toEqual(['A again', 'B']);
    for (let i = 0; i < 10; i++)
      addRecent({ name: `P${i}`, file: `p${i}.fxstudio`, at: 10 + i, text: '{}' }, st);
    expect(listRecent(st)).toHaveLength(RECENT_MAX);
    expect(listRecent(st)[0]!.name).toBe('P9');
    expect(removeRecent(19, st)[0]!.name).toBe('P8');
  });
  it('skips copies too big to keep, and survives broken storage', () => {
    const st = memory();
    addRecent({ name: 'Huge', at: 1, text: 'x'.repeat(RECENT_MAX_CHARS + 1) }, st);
    expect(listRecent(st)).toEqual([]);
    st.setItem('fxstudio.recentProjects', '{oops');
    expect(listRecent(st)).toEqual([]);
  });
  it('shows the file name without folders', () => {
    expect(fileLabel('C:\\pedals\\my.fxstudio')).toBe('my.fxstudio');
    expect(fileLabel('/Users/x/my.fxstudio')).toBe('my.fxstudio');
  });
});

describe('start screen', () => {
  it('defaults to Home; remembers "straight to the editor"', () => {
    const st = memory();
    expect(getStartScreen(st)).toBe('home');
    setStartScreen('editor', st);
    expect(getStartScreen(st)).toBe('editor');
  });
});

describe('unsaved changes', () => {
  const store = () =>
    createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });

  it('an edit is unsaved; a load or a save is a clean point; an empty canvas never asks', () => {
    const s = store();
    const u = createUnsavedTracker(s);
    expect(u.hasUnsavedChanges()).toBe(false);
    s.getState().addNode('util.gain', { x: 0, y: 0 });
    expect(u.hasUnsavedChanges()).toBe(true);
    u.markClean();
    expect(u.hasUnsavedChanges()).toBe(false);
    s.getState().setParam('gain-1', 'amount', -6);
    expect(u.hasUnsavedChanges()).toBe(true);
    s.getState().load(s.getState().graph);
    expect(u.hasUnsavedChanges()).toBe(false);
    s.getState().removeElements(['gain-1']);
    expect(u.hasUnsavedChanges()).toBe(false);
    s.getState().load(emptyGraph());
    expect(u.hasUnsavedChanges()).toBe(false);
  });
});
