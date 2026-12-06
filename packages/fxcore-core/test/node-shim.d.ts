// Minimal Node typings for the tests in this folder only (the repo has no @types/node, and src/
// must stay free of Node APIs). Vitest runs these tests under Node.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readdirSync(path: string): string[];
  export function existsSync(path: string): boolean;
}
