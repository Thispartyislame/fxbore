/**
 * Regenerates docs/screenshot-m2.png. Skipped unless SCREENSHOT=1:
 *   SCREENSHOT=1 pnpm exec playwright test e2e/screenshot.spec.ts
 */
import { expect, test } from '@playwright/test';
import { dropBlock, openApp, port, wire } from './helpers.ts';

test.use({ deviceScaleFactor: 2 });

test('M2 screenshot', async ({ page }) => {
  test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
  await openApp(page);
  await dropBlock(page, 'io.input', 100, 90);
  await dropBlock(page, 'mod.tremolo', 300, 90);
  await dropBlock(page, 'time.delay', 500, 90);
  await dropBlock(page, 'io.output', 720, 90);
  await dropBlock(page, 'control.pot', 300, 300);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'tremolo-1', 'in', 'in'));
  await wire(page, port(page, 'tremolo-1', 'out', 'out'), port(page, 'delay-1', 'in', 'in'));
  await wire(page, port(page, 'delay-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'delay-1', 'in', 'time'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(4);
  await page.getByRole('button', { name: 'Fit all' }).click();
  await page.getByTestId('tab-code').click();
  await page.getByTestId('node-tremolo-1').click();
  await page.getByTestId('hear-it-play').click();
  await expect(page.getByTestId('hear-it')).toHaveAttribute('data-state', 'after');
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'docs/screenshot-m2.png' });
});
