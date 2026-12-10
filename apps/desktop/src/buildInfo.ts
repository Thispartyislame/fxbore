/** Which build this is (vite.config.ts fills it in from git or CI), so feedback can be matched to a commit. */
declare const __FXSTUDIO_BUILD__:
  { version: string; commit: string; run: string | null; date: string } | undefined;

export const BUILD =
  typeof __FXSTUDIO_BUILD__ === 'undefined'
    ? { version: '0.0.0', commit: 'unknown', run: null, date: '' }
    : __FXSTUDIO_BUILD__;

/** "Version 0.0.0, build abc1234 (run 57), 2026-12-10": one line for Home. */
export function buildLabel(b: typeof BUILD = BUILD): string {
  const parts = [`Version ${b.version}`, `build ${b.commit}${b.run ? ` (run ${b.run})` : ''}`];
  if (b.date) parts.push(b.date);
  return parts.join(', ');
}
