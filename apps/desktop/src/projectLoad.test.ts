/**
 * Opening project files in the app (services.loadProject): damaged files are refused with a plain message
 * instead of blanking the app, and every block's migrations run (editor bug hunt 2026-12-10, items 1 and 3).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadProject, ProjectLoadError } from './services.ts';
import { projectShapeProblem } from './lib/projectCheck.ts';
import { addRecent, listRecent } from './lib/recent.ts';
import { typedValue } from './lib/format.ts';
import { BUILD, buildLabel } from './buildInfo.ts';

const good = () => ({
  format: 'fxstudio',
  schemaVersion: 1,
  appVersion: '0.0.0',
  patch: {
    id: 'p',
    nodes: [
      { id: 'in', type: 'io.input', typeVersion: 1, position: { x: 0, y: 0 }, params: {} },
      { id: 'out', type: 'io.output', typeVersion: 1, position: { x: 300, y: 0 }, params: {} },
    ],
    edges: [{ id: 'e', from: { node: 'in', port: 'l' }, to: { node: 'out', port: 'l' } }],
    globals: { sampleRate: 48000, programName: 'Fine', lfoPins: {} },
    annotations: [],
  },
  snapshots: [],
  ui: { viewport: { x: 0, y: 0, zoom: 1 } },
});
type P = ReturnType<typeof good> & { patch: Record<string, unknown> };

function refused(mutate: (p: P) => void): ProjectLoadError {
  const p = good() as P;
  mutate(p);
  try {
    loadProject(JSON.stringify(p));
  } catch (e) {
    expect(e).toBeInstanceOf(ProjectLoadError);
    return e as ProjectLoadError;
  }
  throw new Error('the damaged file was opened');
}

describe('damaged project files are refused, not shown', () => {
  it.each([
    ['a block with no settings', (p: P) => delete (p.patch.nodes[0] as Partial<{ params: unknown }>).params],
    [
      'a block with no position',
      (p: P) => delete (p.patch.nodes[0] as Partial<{ position: unknown }>).position,
    ],
    ['no globals', (p: P) => delete (p.patch as Record<string, unknown>).globals],
    ['a null block', (p: P) => (p.patch.nodes as unknown[]).push(null)],
    [
      'a sample rate that is not a number',
      (p: P) => ((p.patch.globals as { sampleRate: unknown }).sampleRate = 'fast'),
    ],
    ['a wire with a missing end', (p: P) => delete (p.patch.edges[0] as Partial<{ to: unknown }>).to],
  ])('%s', (_, mutate) => {
    const e = refused(mutate);
    expect(e.diagnostic.code).toBe('PROJECT_DAMAGED');
    expect(e.diagnostic.message).toMatch(/damaged/);
  });

  it('a good file opens, and missing optional lists are filled in', () => {
    const p = good() as P;
    delete (p.patch as Record<string, unknown>).annotations;
    delete (p.patch.globals as Partial<{ lfoPins: unknown }>).lfoPins;
    const r = loadProject(JSON.stringify(p));
    expect(r.project.patch.annotations).toEqual([]);
    expect(r.project.patch.globals.lfoPins).toEqual({});
    expect(projectShapeProblem(good())).toBeNull();
  });
});

describe('old blocks are migrated when the app opens a file', () => {
  it('a typeVersion 1 Pot block (0-based "index": 1 = Pot 2) becomes Pot 2 in the 1-based version', () => {
    const p = JSON.parse(
      readFileSync(
        new URL('../../../content/lessons/patches/u1-knob-wired.fxstudio', import.meta.url),
        'utf8',
      ),
    ) as { patch: { nodes: { id: string; typeVersion: number; params: Record<string, unknown> }[] } };
    const pot = p.patch.nodes.find((n) => n.id === 'pot')!;
    pot.typeVersion = 1;
    pot.params.index = { kind: 'const', value: 1 };
    const r = loadProject(JSON.stringify(p));
    const after = r.project.patch.nodes.find((n) => n.id === 'pot')!;
    expect(after.typeVersion).toBe(2);
    expect(after.params.index).toEqual({ kind: 'const', value: 2 });
    expect(r.diagnostics.map((d) => d.code)).toContain('BLOCK_MIGRATED');
  });
});

describe('Recent keeps different files apart', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it('same name in two folders: two entries; the same path again: one', () => {
    const st = mem();
    addRecent({ name: 'Gig', file: 'C:\\pedals\\gig\\delay.fxstudio', at: 1, text: 'a' }, st);
    addRecent({ name: 'Practice', file: 'C:\\pedals\\practice\\delay.fxstudio', at: 2, text: 'b' }, st);
    expect(listRecent(st).map((e) => e.name)).toEqual(['Practice', 'Gig']);
    addRecent({ name: 'Gig 2', file: 'C:\\pedals\\gig\\delay.fxstudio', at: 3, text: 'c' }, st);
    expect(listRecent(st).map((e) => e.name)).toEqual(['Gig 2', 'Practice']);
  });
  it('two different patches downloaded under the same name both stay; the same text again replaces', () => {
    const st = mem();
    addRecent({ name: 'Untitled pedal', file: 'Untitled-pedal.fxstudio', at: 1, text: 'gain' }, st);
    addRecent({ name: 'Untitled pedal', file: 'Untitled-pedal.fxstudio', at: 2, text: 'delay' }, st);
    expect(listRecent(st).map((e) => e.text)).toEqual(['delay', 'gain']);
    addRecent({ name: 'Untitled pedal', file: 'Untitled-pedal.fxstudio', at: 3, text: 'gain' }, st);
    expect(listRecent(st).map((e) => e.text)).toEqual(['gain', 'delay']);
  });
});

describe('typed values in the inspector', () => {
  const pot = { min: 1, max: 6, step: 1 };
  const db = { min: -60, max: 12, step: 0.5 };
  it('an empty box puts the old value back instead of 0', () => {
    expect(typedValue('', db)).toBeNull();
    expect(typedValue('   ', db)).toBeNull();
    expect(typedValue('abc', db)).toBeNull();
  });
  it('whole-number settings are rounded, and values stay in range', () => {
    expect(typedValue('2.5', pot)).toBe(3);
    expect(typedValue('2.4', pot)).toBe(2);
    expect(typedValue('9', pot)).toBe(6);
    expect(typedValue('-12.3', db)).toBe(-12.3);
    expect(typedValue('-100', db)).toBe(-60);
  });
});

describe('build label', () => {
  it('names the version and the commit', () => {
    expect(BUILD.commit).toMatch(/^([0-9a-f]{4,40}|unknown)$/);
    expect(buildLabel({ version: '0.0.0', commit: 'abc1234', run: '57', date: '2026-12-10' })).toBe(
      'Version 0.0.0, build abc1234 (run 57), 2026-12-10',
    );
    expect(buildLabel({ version: '0.0.0', commit: 'unknown', run: null, date: '' })).toBe(
      'Version 0.0.0, build unknown',
    );
  });
});
