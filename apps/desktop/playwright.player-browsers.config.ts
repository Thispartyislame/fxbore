import { defineConfig, devices } from '@playwright/test';

/**
 * The client test player (ADR-027) in the browsers clients use, opened from disk as a client would: run by
 * .github/workflows/player-browsers.yml on Windows and macOS. Pick engines with PLAYER_PROJECTS
 * (comma-separated project names). No dev server: the player is a file.
 */
process.env.PLAYER_BROWSERS = '1';
const all = [
  { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
  { name: 'msedge', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
  { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
];
const pick = (process.env.PLAYER_PROJECTS ?? 'chromium').split(',').map((s) => s.trim());

export default defineConfig({
  testDir: './e2e',
  testMatch: 'player.spec.ts',
  timeout: 60_000,
  reporter: [['list'], ['json', { outputFile: 'player-browsers-results.json' }]],
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: all
    .filter((p) => pick.includes(p.name))
    .map((p) => ({ ...p, use: { ...p.use, viewport: { width: 1440, height: 900 } } })),
});
