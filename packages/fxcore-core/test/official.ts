/**
 * Runs the official FXCore command-line assembler (local, not committed; ADR-004) when it and
 * `dotnet` are installed. Outputs are cached next to the sources so later runs are fast.
 */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { sha256Hex } from '../src/util/sha256.ts';
import { REFERENCE_DIR } from './reference.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

export const OFFICIAL_ASM =
  env['FXCORE_OFFICIAL_ASM'] ?? `${REFERENCE_DIR}/official-tools-2026.1/FXCore/FXCoreCmdAsm.dll`;

export const HAVE_OFFICIAL_ASM =
  existsSync(OFFICIAL_ASM) && spawnSync('dotnet', ['--list-runtimes'], { encoding: 'utf8' }).status === 0;

export interface OfficialResult {
  /** The official .hex, or null when the official tool rejected the program. */
  hex: string | null;
  /** The official listing (holds the error text on rejection). */
  lst: string;
}

function runOne(dir: string, stem: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('dotnet', [OFFICIAL_ASM, '-a', `${stem}.fxc`], { cwd: dir, timeout: 60000 }, () => resolve());
  });
}

/**
 * Assemble `programs` (name -> source) with the official tool, cached in `dir`. Runs `parallel` assemblers
 * at once.
 *
 * Safe when several processes (agents' worktrees) share `dir`:
 * - files are content-addressed, `<name>.<first 12 hex digits of the source's SHA-256>`, so checkouts with
 *   different sources never touch the same files;
 * - each program is assembled in a private temporary directory, then its `.hex`/`.lst` and last its `.fxc`
 *   are renamed into `dir` (atomic on one file system). A `.fxc` in `dir` therefore means the outputs next
 *   to it are complete, and no reader ever sees a half-written file.
 */
export async function assembleOfficial(
  dir: string,
  programs: ReadonlyMap<string, string>,
  parallel = 8,
): Promise<Map<string, OfficialResult>> {
  mkdirSync(dir, { recursive: true });
  const todo: Array<[stem: string, src: string]> = [];
  const stems = new Map<string, string>();
  for (const [name, src] of programs) {
    const stem = `${name}.${sha256Hex(new TextEncoder().encode(src)).slice(0, 12)}`;
    stems.set(name, stem);
    const fxc = `${dir}/${stem}.fxc`;
    const cached = existsSync(fxc) && readFileSync(fxc, 'utf8') === src && existsSync(`${dir}/${stem}.lst`);
    if (!cached) todo.push([stem, src]);
  }
  const assembleInto = async (stem: string, src: string): Promise<void> => {
    const tmp = mkdtempSync(`${dir}/.tmp-${stem.slice(0, 40)}-`);
    try {
      writeFileSync(`${tmp}/${stem}.fxc`, src);
      await runOne(tmp, stem);
      for (const ext of ['hex', 'lst', 'fxc'])
        if (existsSync(`${tmp}/${stem}.${ext}`)) renameSync(`${tmp}/${stem}.${ext}`, `${dir}/${stem}.${ext}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  };
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      const [stem, src] = todo[next++] as [string, string];
      await assembleInto(stem, src);
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  const out = new Map<string, OfficialResult>();
  for (const [name, stem] of stems) {
    const hexPath = `${dir}/${stem}.hex`;
    const hex = existsSync(hexPath) ? readFileSync(hexPath, 'utf8') : '';
    const lstPath = `${dir}/${stem}.lst`;
    out.set(name, {
      hex: hex.trim() ? hex : null,
      lst: existsSync(lstPath) ? readFileSync(lstPath, 'utf8') : '',
    });
  }
  return out;
}
