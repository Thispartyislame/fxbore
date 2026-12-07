import { defineConfig, devices } from '@playwright/test';

/**
 * Each git worktree can run its own dev server: set FXSTUDIO_E2E_PORT so Playwright never reuses (and tests)
 * a server started from another checkout. Defaults to 5292.
 */
const PORT = Number(process.env.FXSTUDIO_E2E_PORT ?? 5292);

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `pnpm exec vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
