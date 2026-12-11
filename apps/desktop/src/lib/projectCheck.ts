/**
 * The app's own check that an opened project has the shape the editor needs, before anything renders it.
 *
 * The graph package's loader checks only that `patch.nodes` and `patch.edges` are lists. A node without a
 * position or settings, a missing `globals`, or a sample rate that isn't a number used to blank the whole
 * app (and stay on the Recent list, blanking it again). This finds those first, so the file is refused
 * with a plain message instead. Pure: no store or package access, so it is easy to test.
 */

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isPortRef = (v: unknown) => isObj(v) && isStr(v.node) && isStr(v.port);

/**
 * What is wrong with this project's shape, for the expert detail line ("block 2 has no position"), or null when
 * the editor can show it. Fills in the two optional lists older or hand-made files may leave out
 * (`patch.annotations`, `globals.lfoPins`) and drops a damaged saved view.
 */
export function projectShapeProblem(project: unknown): string | null {
  if (!isObj(project)) return 'the file is not an object';
  const patch = project.patch;
  if (!isObj(patch)) return 'patch is missing';
  const g = patch.globals;
  if (!isObj(g)) return 'patch.globals is missing';
  if (!isStr(g.programName)) return 'globals.programName is not text';
  if (!isNum(g.sampleRate) || g.sampleRate <= 0)
    return `globals.sampleRate is ${JSON.stringify(g.sampleRate)}, not a positive number`;
  if (g.lfoPins === undefined) g.lfoPins = {};
  else if (!isObj(g.lfoPins)) return 'globals.lfoPins is not an object';
  if (!Array.isArray(patch.nodes) || !Array.isArray(patch.edges))
    return 'patch.nodes or patch.edges is missing';
  if (patch.annotations === undefined) patch.annotations = [];
  else if (!Array.isArray(patch.annotations)) return 'patch.annotations is not a list';

  const ids = new Set<string>();
  for (const [i, n] of (patch.nodes as unknown[]).entries()) {
    const at = `block ${i + 1}`;
    if (!isObj(n)) return `${at} is ${JSON.stringify(n)}, not a block`;
    if (!isStr(n.id) || n.id === '') return `${at} has no id`;
    if (ids.has(n.id)) return `two blocks have the id "${n.id}"`;
    ids.add(n.id);
    if (!isStr(n.type)) return `${at} ("${n.id}") has no type`;
    if (!isNum(n.typeVersion)) return `${at} ("${n.id}") has no typeVersion`;
    if (!isObj(n.position) || !isNum(n.position.x) || !isNum(n.position.y))
      return `${at} ("${n.id}") has no position`;
    if (!isObj(n.params)) return `${at} ("${n.id}") has no params`;
    for (const [k, b] of Object.entries(n.params))
      if (!isObj(b) || !isStr(b.kind)) return `${at} ("${n.id}") setting "${k}" is damaged`;
    if (n.label !== undefined && !isStr(n.label)) return `${at} ("${n.id}") label is not text`;
  }
  for (const [i, e] of (patch.edges as unknown[]).entries()) {
    const at = `wire ${i + 1}`;
    if (!isObj(e)) return `${at} is ${JSON.stringify(e)}, not a wire`;
    if (!isStr(e.id)) return `${at} has no id`;
    if (!isPortRef(e.from) || !isPortRef(e.to)) return `${at} ("${e.id}") has a damaged end`;
  }
  if (project.snapshots !== undefined) {
    if (!Array.isArray(project.snapshots)) return 'snapshots is not a list';
    for (const [i, s] of (project.snapshots as unknown[]).entries())
      if (!isObj(s) || !isStr(s.id) || !isStr(s.name) || !isObj(s.params))
        return `snapshot ${i + 1} is damaged`;
  }
  const ui = project.ui;
  if (isObj(ui) && ui.viewport !== undefined) {
    const v = ui.viewport;
    if (!isObj(v) || !isNum(v.x) || !isNum(v.y) || !isNum(v.zoom) || v.zoom <= 0) delete ui.viewport;
  }
  return null;
}

/** The plain message for a damaged project (the detail says exactly what). */
export const DAMAGED_PROJECT =
  "This project file is damaged, so it can't be opened. If you have another copy of it, try that one.";
