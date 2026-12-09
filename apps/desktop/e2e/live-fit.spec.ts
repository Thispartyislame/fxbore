/**
 * The Live guitar panel shows everything without scrolling, playing and with its setup steps open, from the
 * smallest supported window (1280x720) up: the steps open beside the controls, not under them.
 */
import { expect, test } from '@playwright/test';
import { buildInputGainOutput, pickSource } from './helpers.ts';

// Chromium's fake capture device stands in for an audio interface.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});
test.describe.configure({ mode: 'parallel' });

for (const [w, h] of [
  [1280, 720],
  [1366, 768],
  [1920, 1080],
] as const)
  test(`live guitar panel fits a ${w}x${h} window with nothing to scroll`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await buildInputGainOutput(page);
    await page.getByTestId('learn-toggle').click(); // Learn mode adds a line: the tallest panel
    await pickSource(page, 'live');
    if (!(await page.getByTestId('live-panel').isVisible())) await page.getByTestId('live-open').click();
    const device = page.getByTestId('live-device');
    if (await device.isDisabled()) await page.getByTestId('live-look-again').click();
    await device.selectOption({ label: 'Fake Default Audio Input' });
    await page.getByTestId('play').click();
    await expect(page.getByTestId('play')).toHaveText('■ Stop');
    const panel = page.getByTestId('live-panel');
    for (const helpOpen of [false, true]) {
      if (helpOpen) await page.getByTestId('live-help').click();
      await expect(page.getByTestId('live-help-steps')).toHaveCount(helpOpen ? 1 : 0);
      const m = await panel.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { scroll: el.scrollHeight - el.clientHeight, left: r.left, right: r.right, bottom: r.bottom };
      });
      expect(m.scroll, `help ${helpOpen ? 'open' : 'closed'}: no scrolling`).toBeLessThanOrEqual(0);
      expect(m.left).toBeGreaterThanOrEqual(0);
      expect(m.right).toBeLessThanOrEqual(w);
      expect(m.bottom).toBeLessThanOrEqual(h);
    }
  });
