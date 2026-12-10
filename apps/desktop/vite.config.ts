/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Which build this is, shown on Home so feedback can be matched to a commit: CI's commit if set, else the
 * checkout's own (`git rev-parse --short HEAD`), else "unknown" (e.g. a source zip without git).
 */
function buildInfo() {
  let commit = process.env.GITHUB_SHA?.slice(0, 7) ?? '';
  if (!commit) {
    try {
      commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
    } catch {
      commit = '';
    }
  }
  let version = '0.0.0';
  try {
    version = (
      JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
    ).version;
  } catch {
    // keep the default
  }
  return {
    version,
    commit: /^[0-9a-f]{4,40}$/.test(commit) ? commit : 'unknown',
    run: process.env.GITHUB_RUN_NUMBER ?? null,
    date: new Date().toISOString().slice(0, 10),
  };
}

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  worker: { format: 'es' },
  define: { __FXSTUDIO_BUILD__: JSON.stringify(buildInfo()) },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
