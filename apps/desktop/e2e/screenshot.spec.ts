/**
 * Regenerates docs/screenshot-m3.png. Skipped unless SCREENSHOT=1:
 *   SCREENSHOT=1 pnpm exec playwright test e2e/screenshot.spec.ts
 * SCREENSHOT_EXTRA=<dir> also writes the Snapshots & A/B tab and the binding editor there, for review.
 */
import { expect, test } from '@playwright/test';
import { dropBlock, openApp, pickSource, port, setNumber, wire } from './helpers.ts';

test.use({ deviceScaleFactor: 2 });

test('M3 screenshot', async ({ page }) => {
  test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
  await openApp(page);
  await dropBlock(page, 'io.input', 100, 90);
  await dropBlock(page, 'mod.tremolo', 330, 90);
  await dropBlock(page, 'time.delay', 560, 90);
  await dropBlock(page, 'io.output', 790, 90);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'tremolo-1', 'in', 'in'));
  await wire(page, port(page, 'tremolo-1', 'out', 'out'), port(page, 'delay-1', 'in', 'in'));
  await wire(page, port(page, 'delay-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await wire(page, port(page, 'delay-1', 'out', 'out'), port(page, 'output-1', 'in', 'r'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(4);
  // Delay time on Knob 1, feedback on Knob 2, tremolo depth on Switch 1.
  await page.getByTestId('node-delay-1').click();
  await page.getByTestId('source-time').selectOption('pot');
  await page.getByTestId('source-feedback').selectOption('pot');
  await page.getByTestId('node-tremolo-1').click();
  await page.getByTestId('source-depth').selectOption('switch');
  await setNumber(page, 'When off in %', 20);
  await setNumber(page, 'When on in %', 90);
  await page.getByRole('button', { name: 'Fit all' }).click();
  await page.getByTestId('node-delay-1').click();
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'clip:guitar-riff');
  await page.getByTestId('play').click();
  await page.getByTestId('knob-0').focus();
  await page.getByTestId('knob-0').press('PageUp');
  await page.getByTestId('switch-0').click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'docs/screenshot-m3.png' });

  const extra = process.env.SCREENSHOT_EXTRA;
  if (extra) {
    await page.getByTestId('tab-snapshots').click();
    await page.getByTestId('snap-save').click();
    await page.getByTestId('ab-choice-b').selectOption({ label: 'Snapshot 1' });
    await page.getByTestId('ab-on').check();
    await expect(page.getByTestId('ab-match')).toHaveAttribute('data-state', 'ready', { timeout: 20_000 });
    await page.screenshot({ path: `${extra}/snapshots-tab.png` });
    await page.getByTestId('tab-sim').click();
    await page.getByTestId('play').click();
    await page.getByTestId('node-delay-1').click();
    await page.screenshot({ path: `${extra}/stopped.png` });
  }
});
