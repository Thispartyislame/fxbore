/**
 * UI review screenshots: a beginner (Learn mode on) in the Tremolo lesson with the Tremolo block selected,
 * at the two window sizes from the review, dark and light. Skipped unless SCREENSHOT=1:
 *   SCREENSHOT=1 SCREENSHOT_DIR=<dir> pnpm exec playwright test e2e/screenshot-ui-review.spec.ts
 * Writes <dir>/ui-<width>x<height>-<theme>.png (default dir: docs/ui-review).
 */
import { expect, test } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });

const SIZES = [
  { width: 1920, height: 1040 },
  { width: 1366, height: 768 },
] as const;

for (const size of SIZES) {
  for (const theme of ['dark', 'light'] as const) {
    test(`UI review screenshot ${size.width}x${size.height} ${theme}`, async ({ page }) => {
      test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshots');
      const dir = process.env.SCREENSHOT_DIR ?? 'docs/ui-review';
      await page.setViewportSize(size);
      await page.addInitScript(() => {
        localStorage.setItem('fxstudio.learnMode', 'beginner');
        localStorage.setItem('fxstudio.startScreen', 'editor');
      });
      await page.goto('/');
      if (theme === 'light') await page.getByRole('button', { name: 'Switch to light theme' }).click();
      await page.getByTestId('lessons-menu').click();
      await page.getByTestId('lesson-u2-l1-tremolo').click();
      await expect(page.getByTestId('lesson-card')).toContainText('Wobble the volume');
      await page.getByTestId('node-trem').click();
      await expect(page.getByTestId('one-liner')).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${dir}/ui-${size.width}x${size.height}-${theme}.png` });
    });
  }
}
