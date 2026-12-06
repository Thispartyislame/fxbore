/**
 * Golden-test plumbing: find each official example program and its expected .hex, and
 * explain the first difference between two .hex files. Pure: file access goes through
 * a small adapter so this runs anywhere (tests pass a Node adapter).
 *
 * Layout under the reference dir (default /home/user/docs/reference, env FXCORE_REFERENCE_DIR):
 *   ftxnoize-FXCore/Complete_FXC/<name>.fxc   fixtures
 *   golden/<name>.hex                         official FXCore Asm output (preferred)
 *   golden-provisional/<name>.hex             provisional oracle output (fallback, ADR-004)
 */

export interface ReadonlyFs {
  exists(path: string): boolean;
  readText(path: string): string;
  /** File names (not paths) in a directory. */
  listDir(path: string): string[];
}

export type GoldenProvenance = 'official' | 'provisional';

export interface GoldenCase {
  /** File name without `.fxc`. */
  name: string;
  fxcPath: string;
  expectedHexPath: string | null;
  provenance: GoldenProvenance | null;
}

export const FIXTURE_SUBDIR = 'ftxnoize-FXCore/Complete_FXC';
export const GOLDEN_SUBDIR = 'golden';
export const PROVISIONAL_SUBDIR = 'golden-provisional';

const join = (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/');

/** Discover fixtures and their expected outputs, sorted by name (deterministic). */
export function discoverGoldenCases(referenceDir: string, fs: ReadonlyFs): GoldenCase[] {
  const fixtureDir = join(referenceDir, FIXTURE_SUBDIR);
  if (!fs.exists(fixtureDir)) return [];
  return fs
    .listDir(fixtureDir)
    .filter((f) => f.toLowerCase().endsWith('.fxc'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((file): GoldenCase => {
      const name = file.slice(0, -4);
      const official = join(referenceDir, GOLDEN_SUBDIR, `${name}.hex`);
      const provisional = join(referenceDir, PROVISIONAL_SUBDIR, `${name}.hex`);
      const fxcPath = join(fixtureDir, file);
      if (fs.exists(official)) return { name, fxcPath, expectedHexPath: official, provenance: 'official' };
      if (fs.exists(provisional))
        return { name, fxcPath, expectedHexPath: provisional, provenance: 'provisional' };
      return { name, fxcPath, expectedHexPath: null, provenance: null };
    });
}

export interface HexDifference {
  /** 1-based line (= record index + 1 when one record per line). */
  line: number;
  expected: string | null;
  actual: string | null;
  /** Index of the first differing character within the line, when both lines exist. */
  column?: number;
}

export interface HexDiff {
  identical: boolean;
  first?: HexDifference;
  /** Human-readable explanation for test failure messages. */
  summary: string;
}

/** Split into lines, keeping each line's terminator so EOL differences are visible. */
function splitKeepEol(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

const show = (s: string | null): string =>
  s === null ? '<missing>' : JSON.stringify(s).replace(/\\r/g, '\\r').replace(/\\n/g, '\\n');

/** Byte-exact comparison of two .hex texts, reporting the first differing record (line). */
export function diffHex(expected: string, actual: string): HexDiff {
  if (expected === actual) return { identical: true, summary: 'identical' };
  const e = splitKeepEol(expected);
  const a = splitKeepEol(actual);
  const n = Math.max(e.length, a.length);
  for (let i = 0; i < n; i++) {
    const el = e[i] ?? null;
    const al = a[i] ?? null;
    if (el === al) continue;
    const first: HexDifference = { line: i + 1, expected: el, actual: al };
    let what = 'record differs';
    if (el === null) what = 'actual output has extra records';
    else if (al === null) what = 'actual output is missing records';
    else {
      let c = 0;
      while (c < el.length && c < al.length && el[c] === al[c]) c++;
      first.column = c + 1;
      const eBody = el.replace(/\r?\n$/, '');
      const aBody = al.replace(/\r?\n$/, '');
      if (eBody === aBody) what = 'line endings differ';
      else if (eBody.toUpperCase() === aBody.toUpperCase()) what = 'hex digit case differs';
      else if (c >= 9) what = `data differs at data byte ${Math.floor((c - 9) / 2)}`;
      else if (c >= 7) what = 'record type differs';
      else if (c >= 3) what = 'address differs';
      else if (c >= 1) what = 'byte count differs';
    }
    return {
      identical: false,
      first,
      summary:
        `first difference at record ${i + 1} (${what})` +
        (first.column ? `, column ${first.column}` : '') +
        `\n  expected: ${show(el)}\n  actual:   ${show(al)}` +
        `\n  (${e.length} expected lines, ${a.length} actual lines)`,
    };
  }
  // Unreachable in practice: strings differ but every line matched.
  return { identical: false, summary: 'outputs differ' };
}
