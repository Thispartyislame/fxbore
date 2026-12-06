import type { Diagnostic, GraphNode, ProjectFile } from '@fxstudio/contracts';
import type { BlockDefs } from './defs.ts';
import { CURRENT_SCHEMA_VERSION, migrate, type RawProject } from './migrations/index.ts';

/** `.fxstudio` save/load (ADR-003). */

export class ProjectLoadError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
    this.name = 'ProjectLoadError';
  }
}

export interface LoadResult {
  project: ProjectFile;
  /** True when the file was written by a newer app: show it, but don't let the user overwrite it. */
  readOnly: boolean;
  /** Schema version found in the file before migration. */
  sourceSchemaVersion: number;
  diagnostics: Diagnostic[];
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

/** Stable JSON: keys sorted alphabetically at every level, two-space indent, trailing newline. */
export function saveProject(p: ProjectFile): string {
  return `${JSON.stringify(sortKeys(p), null, 2)}\n`;
}

function fail(code: string, message: string, detail: string): never {
  throw new ProjectLoadError({ severity: 'error', code, message, detail });
}

/** Parses, checks and migrates a project. Throws `ProjectLoadError` if the file can't be used at all. */
export function loadProjectWithInfo(json: string, defs?: BlockDefs): LoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    fail(
      'PROJECT_NOT_JSON',
      "This file isn't a FXCore Studio project, or it got damaged.",
      `JSON parse error: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(
      'PROJECT_BAD_SHAPE',
      "This file isn't a FXCore Studio project.",
      'Top-level value is not an object.',
    );
  }
  const obj = raw as RawProject;
  const version = obj.schemaVersion ?? 0;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    fail(
      'PROJECT_BAD_VERSION',
      'This project file has a damaged version number.',
      `schemaVersion = ${JSON.stringify(version)}`,
    );
  }
  if (obj.format !== undefined && obj.format !== 'fxstudio') {
    fail(
      'PROJECT_BAD_FORMAT',
      "This file isn't a FXCore Studio project.",
      `format = ${JSON.stringify(obj.format)}`,
    );
  }
  if (version > 0 && obj.format === undefined) {
    fail('PROJECT_BAD_FORMAT', "This file isn't a FXCore Studio project.", 'Missing "format": "fxstudio".');
  }

  const diagnostics: Diagnostic[] = [];
  let readOnly = false;
  let migrated: RawProject;
  if (version > CURRENT_SCHEMA_VERSION) {
    readOnly = true;
    migrated = obj;
    diagnostics.push({
      severity: 'warning',
      code: 'PROJECT_NEWER_VERSION',
      message:
        'This project was saved by a newer version of FXCore Studio. You can look at it, but saving is turned off so nothing gets lost. Update the app to edit it.',
      detail: `File schemaVersion ${version} > supported ${CURRENT_SCHEMA_VERSION}; opened read-only without migration.`,
    });
  } else {
    migrated = migrate(obj, version);
    if (version < CURRENT_SCHEMA_VERSION) {
      diagnostics.push({
        severity: 'info',
        code: 'PROJECT_MIGRATED',
        message:
          'This project was made with an older version of the app and has been updated. Save it to keep the update.',
        detail: `Migrated schemaVersion ${version} -> ${CURRENT_SCHEMA_VERSION}.`,
      });
    }
  }

  const patch = migrated.patch as Record<string, unknown> | undefined;
  if (!patch || typeof patch !== 'object' || !Array.isArray(patch.nodes) || !Array.isArray(patch.edges)) {
    fail(
      'PROJECT_BAD_SHAPE',
      'This project file is missing its blocks or wires.',
      'patch.nodes / patch.edges missing.',
    );
  }

  const project = migrated as unknown as ProjectFile;
  if (defs && !readOnly) {
    project.patch.nodes = project.patch.nodes.map((n) => migrateNode(n, defs, diagnostics));
  }

  return {
    project,
    readOnly,
    sourceSchemaVersion: version,
    diagnostics,
  };
}

/**
 * Per-block param upgrades (ADR-003, ADR-009): a node saved with an older `typeVersion` runs its block's
 * `migrate` hook and is stamped with the current version.
 */
function migrateNode(n: GraphNode, defs: BlockDefs, diagnostics: Diagnostic[]): GraphNode {
  const def = defs.get(n.type);
  if (!def || typeof n.typeVersion !== 'number' || n.typeVersion >= def.version) return n;
  const params = def.migrate ? def.migrate(n.params ?? {}, n.typeVersion) : n.params;
  diagnostics.push({
    severity: 'info',
    code: 'BLOCK_MIGRATED',
    message: `A ${def.title} block was updated to the newest version.`,
    detail: `Node "${n.id}": ${def.type} v${n.typeVersion} -> v${def.version}${def.migrate ? ' (migrate hook ran)' : ' (no param changes)'}.`,
    nodeId: n.id,
  });
  return { ...n, params, typeVersion: def.version };
}

/**
 * Contract surface: parse + migrate (file schema, and per-block params when `defs` is given).
 * Use `loadProjectWithInfo` to learn about read-only files.
 */
export function loadProject(json: string, defs?: BlockDefs): ProjectFile {
  return loadProjectWithInfo(json, defs).project;
}

export { CURRENT_SCHEMA_VERSION };
