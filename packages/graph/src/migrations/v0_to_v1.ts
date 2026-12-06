import type { RawProject } from './index.ts';

/**
 * v0 -> v1. Version 0 is the pre-ADR-003 draft layout used by early prototypes: no `format` tag,
 * no `annotations`, no `globals.lfoPins`, no `snapshots`/`ui`, and node positions stored as `x`/`y` on the
 * node. This step exists mainly to exercise the migration machinery with a fixture.
 */
export function v0ToV1(raw: RawProject): RawProject {
  const patch = (raw.patch ?? {}) as Record<string, unknown>;
  const globals = (patch.globals ?? {}) as Record<string, unknown>;
  const nodes = Array.isArray(patch.nodes) ? (patch.nodes as Array<Record<string, unknown>>) : [];
  return {
    ...raw,
    format: 'fxstudio',
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '0.0.0',
    snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
    ui: raw.ui ?? { viewport: { x: 0, y: 0, zoom: 1 } },
    patch: {
      ...patch,
      annotations: Array.isArray(patch.annotations) ? patch.annotations : [],
      edges: Array.isArray(patch.edges) ? patch.edges : [],
      globals: {
        sampleRate: 48000,
        programName: 'Untitled',
        ...globals,
        lfoPins: globals.lfoPins ?? {},
      },
      nodes: nodes.map((n) => {
        const { x, y, ...rest } = n;
        return {
          typeVersion: 1,
          params: {},
          ...rest,
          position: rest.position ?? { x: typeof x === 'number' ? x : 0, y: typeof y === 'number' ? y : 0 },
        };
      }),
    },
  };
}
