/**
 * Source of truth for the lesson start/solution patches in content/lessons/patches/.
 * The .fxstudio files are generated from these with the real saveProject; a unit test fails if the
 * files on disk drift from what this module produces (regenerate with WRITE_LESSON_PATCHES=1).
 */
import type { GraphNode, PatchGraph, ProjectFile } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { CURRENT_SCHEMA_VERSION, saveProject } from '@fxstudio/graph';

function node(id: string, type: string, x: number, y: number): GraphNode {
  const def = BLOCKS.get(type);
  if (!def) throw new Error(`unknown block ${type}`);
  const params: GraphNode['params'] = {};
  for (const p of def.params) params[p.id] = { kind: 'const', value: p.default };
  return { id, type, typeVersion: def.version, position: { x, y }, params };
}

function project(id: string, name: string, edges: PatchGraph['edges']): ProjectFile {
  return {
    format: 'fxstudio',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion: '0.0.0',
    patch: {
      id,
      nodes: [node('in', 'io.input', 0, 0), node('out', 'io.output', 384, 0)],
      edges,
      globals: { sampleRate: 48000, programName: name, lfoPins: {} },
      annotations: [],
    },
    snapshots: [],
    ui: { viewport: { x: 0, y: 0, zoom: 1 } },
  };
}

/**
 * u1-l1 highlights `edge:in-out`, so the single wire is given that id explicitly.
 * Only left -> left is wired: the lesson text talks about "the wire" (one) and its goals check l -> l.
 */
export const LESSON_PATCHES: Record<string, string> = {
  'patches/thru.fxstudio': saveProject(
    project('thru', 'Straight through', [
      { id: 'in-out', from: { node: 'in', port: 'l' }, to: { node: 'out', port: 'l' } },
    ]),
  ),
  'patches/empty-in-out.fxstudio': saveProject(project('empty-in-out', 'Input and Output', [])),
};
