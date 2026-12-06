// Minimal Node typings for the tests in this folder only (the repo has no @types/node, and src/
// must stay free of Node APIs). Vitest runs these tests under Node.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readdirSync(path: string): string[];
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: string): void;
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function renameSync(from: string, to: string): void;
  export function rmSync(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
}
declare const performance: { now(): number };
declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}
declare module 'node:child_process' {
  export function spawnSync(
    cmd: string,
    args: readonly string[],
    opts?: { encoding?: 'utf8' },
  ): { status: number | null; error?: Error };
  export function execFile(
    cmd: string,
    args: readonly string[],
    opts: { cwd?: string; timeout?: number },
    cb: (err: Error | null) => void,
  ): void;
}
interface ImportMeta {
  readonly url: string;
}
declare const console: { log(...args: unknown[]): void };
