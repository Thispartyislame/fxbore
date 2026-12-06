/**
 * Runs the official FXCore command-line assembler (local, not committed; ADR-004) when it and
 * `dotnet` are installed. Outputs are cached next to the sources so later runs are fast.
 */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

function runOne(dir: string, name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('dotnet', [OFFICIAL_ASM, '-a', `${name}.fxc`], { cwd: dir, timeout: 60000 }, () => resolve());
  });
}

/**
 * Assemble `programs` (name -> source) with the official tool in `dir`, reusing cached results
 * whose source is unchanged. Runs `parallel` assemblers at once.
 */
export async function assembleOfficial(
  dir: string,
  programs: ReadonlyMap<string, string>,
  parallel = 8,
): Promise<Map<string, OfficialResult>> {
  mkdirSync(dir, { recursive: true });
  const todo: string[] = [];
  for (const [name, src] of programs) {
    const fxc = `${dir}/${name}.fxc`;
    const cached = existsSync(fxc) && readFileSync(fxc, 'utf8') === src && existsSync(`${dir}/${name}.lst`);
    if (!cached) {
      writeFileSync(fxc, src);
      for (const ext of ['hex', 'lst'])
        if (existsSync(`${dir}/${name}.${ext}`)) writeFileSync(`${dir}/${name}.${ext}`, '');
      todo.push(name);
    }
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) await runOne(dir, todo[next++] as string);
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  const out = new Map<string, OfficialResult>();
  for (const name of programs.keys()) {
    const hexPath = `${dir}/${name}.hex`;
    const hex = existsSync(hexPath) ? readFileSync(hexPath, 'utf8') : '';
    const lstPath = `${dir}/${name}.lst`;
    out.set(name, {
      hex: hex.trim() ? hex : null,
      lst: existsSync(lstPath) ? readFileSync(lstPath, 'utf8') : '',
    });
  }
  return out;
}
