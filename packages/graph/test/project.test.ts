import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '@fxstudio/contracts';
import {
  CURRENT_SCHEMA_VERSION,
  loadProject,
  loadProjectWithInfo,
  lower,
  migrate,
  MIGRATIONS,
  ProjectLoadError,
  saveProject,
  validateGraph,
} from '../src/index.ts';
import { DEFS, m1Patch } from './helpers.ts';
import v0Minimal from './fixtures/v0-minimal.json';

const fixture = (name: 'v0-minimal') => JSON.stringify({ 'v0-minimal': v0Minimal }[name]);

function project(): ProjectFile {
  return {
    format: 'fxstudio',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion: '0.1.0',
    patch: m1Patch(),
    snapshots: [],
    ui: { viewport: { x: 0, y: 0, zoom: 1 } },
  };
}

describe('project file', () => {
  it('saves with sorted keys, 2-space indent and a trailing newline', () => {
    const text = saveProject(project());
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.split('\n')[1]).toBe('  "appVersion": "0.1.0",');
    const top = Object.keys(JSON.parse(text));
    expect(top).toEqual([...top].sort());
    expect(text).toMatchSnapshot();
  });

  it('is byte-deterministic regardless of key insertion order', () => {
    const p = project();
    const shuffled: ProjectFile = {
      ui: p.ui,
      snapshots: [],
      patch: p.patch,
      appVersion: '0.1.0',
      schemaVersion: 1,
      format: 'fxstudio',
    };
    expect(saveProject(shuffled)).toBe(saveProject(p));
    const nodesRev = {
      ...p,
      patch: { ...p.patch, globals: { lfoPins: {}, programName: 'First sound', sampleRate: 48000 } },
    };
    expect(saveProject(nodesRev)).toBe(saveProject(p));
  });

  it('round-trips', () => {
    const p = project();
    const text = saveProject(p);
    expect(loadProject(text)).toEqual(JSON.parse(text));
    expect(saveProject(loadProject(text))).toBe(text);
  });

  it('migrates the v0 fixture to the current schema', () => {
    const r = loadProjectWithInfo(fixture('v0-minimal'));
    expect(r.sourceSchemaVersion).toBe(0);
    expect(r.readOnly).toBe(false);
    expect(r.project.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(r.project.format).toBe('fxstudio');
    expect(r.diagnostics.map((d) => d.code)).toEqual(['PROJECT_MIGRATED']);
    expect(r.project.patch.nodes[1]!.position).toEqual({ x: 200, y: 40 });
    expect(r.project.patch.globals.lfoPins).toEqual({});
    expect(validateGraph(r.project.patch, DEFS)).toEqual([]);
    expect(saveProject(r.project)).toMatchSnapshot();
  });

  it('runs a block migrate hook for nodes saved with an older typeVersion', () => {
    const gain = DEFS.get('util.gain')!;
    const defs = new Map(DEFS);
    defs.set('util.gain', {
      ...gain,
      version: 2,
      migrate: (params, from) => (from === 1 ? { ...params, amount: { kind: 'const', value: -3 } } : params),
    });
    const r = loadProjectWithInfo(saveProject(project()), defs);
    const node = r.project.patch.nodes.find((n) => n.id === 'gain')!;
    expect(node.typeVersion).toBe(2);
    expect(node.params.amount).toEqual({ kind: 'const', value: -3 });
    expect(r.diagnostics.map((d) => d.code)).toEqual(['BLOCK_MIGRATED']);
    // without defs nothing changes
    expect(loadProject(saveProject(project())).patch.nodes.find((n) => n.id === 'gain')!.typeVersion).toBe(1);
  });

  it('every migration step from 0 is registered', () => {
    for (let v = 0; v < CURRENT_SCHEMA_VERSION; v++) expect(MIGRATIONS[v]).toBeTypeOf('function');
    expect(() => migrate({}, -5)).toThrow();
  });

  it('opens newer files read-only without migrating', () => {
    const p = { ...project(), schemaVersion: CURRENT_SCHEMA_VERSION + 1, futureField: true };
    const r = loadProjectWithInfo(JSON.stringify(p));
    expect(r.readOnly).toBe(true);
    expect(r.diagnostics[0]!.code).toBe('PROJECT_NEWER_VERSION');
    expect((r.project as unknown as { futureField: boolean }).futureField).toBe(true);
  });

  it('rejects broken files with a friendly error', () => {
    const code = (s: string) => {
      try {
        loadProject(s);
      } catch (e) {
        expect(e).toBeInstanceOf(ProjectLoadError);
        return (e as ProjectLoadError).diagnostic.code;
      }
      return 'none';
    };
    expect(code('{nope')).toBe('PROJECT_NOT_JSON');
    expect(code('[]')).toBe('PROJECT_BAD_SHAPE');
    expect(code('{"format":"other","schemaVersion":1}')).toBe('PROJECT_BAD_FORMAT');
    expect(code('{"schemaVersion":1}')).toBe('PROJECT_BAD_FORMAT');
    expect(code('{"format":"fxstudio","schemaVersion":"1"}')).toBe('PROJECT_BAD_VERSION');
    expect(code('{"format":"fxstudio","schemaVersion":1,"patch":{}}')).toBe('PROJECT_BAD_SHAPE');
  });
});

describe('pot and switch numbers are 1-based from block version 2', () => {
  const v1 = (type: string, index: number) => ({
    id: 'n',
    type,
    typeVersion: 1,
    position: { x: 0, y: 0 },
    params: { index: { kind: 'const' as const, value: index } },
  });

  it('loading a v1 file adds one to the saved knob and switch numbers', () => {
    for (const [type, saved, now] of [
      ['control.pot', 0, 1],
      ['control.pot', 5, 6],
      ['control.switch', 2, 3],
    ] as const) {
      const p = project();
      p.patch = { ...p.patch, nodes: [v1(type, saved)] };
      const loaded = loadProject(saveProject(p), DEFS);
      expect(loaded.patch.nodes[0]!.typeVersion).toBe(2);
      expect(loaded.patch.nodes[0]!.params['index']).toEqual({ kind: 'const', value: now });
    }
  });

  it('lowering an unmigrated v1 node uses the same chip control it meant', () => {
    const p = project();
    p.patch = { ...p.patch, nodes: [...p.patch.nodes, v1('control.pot', 2)] };
    const r = lower(p.patch, DEFS);
    expect(r.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(JSON.stringify(r.ir.instances.find((i) => i.nodeId === 'n'))).toContain('"POT2_SMTH"');
  });
});
