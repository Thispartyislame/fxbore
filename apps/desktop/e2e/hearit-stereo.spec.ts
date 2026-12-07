/** Stereo "Hear it": a block with left and right outputs plays them to the left and right speakers. */
import { expect, test } from '@playwright/test';
import { dbAttr, dropBlock, openApp } from './helpers.ts';

test('Hear it: Pan at -70% plays louder in the left speaker than the right', async ({ page }) => {
  await openApp(page);
  await dropBlock(page, 'util.pan', 300, 150);
  await page.locator('[data-testid^="node-pan"]').first().click();
  const hear = page.getByTestId('hear-it');
  await expect(hear).toHaveAttribute('data-stereo', 'yes');
  await expect(page.getByTestId('hear-it-stereo')).toContainText('left and right speakers');
  await page.getByTestId('hear-it-source').selectOption('test:sine');
  await page.getByTestId('hear-it-play').click();
  await expect(hear).toHaveAttribute('data-state', 'after');
  await expect.poll(() => dbAttr(hear, 'data-peak-r-db'), { timeout: 5000 }).toBeGreaterThan(-60);
  await page.waitForTimeout(300);
  const l = await dbAttr(hear, 'data-peak-l-db');
  const r = await dbAttr(hear, 'data-peak-r-db');
  console.log(`Hear it, Pan -70%: left ${l} dBFS, right ${r} dBFS`);
  // The emulator gives 12.4 dB between the sides for this setting (unit test); allow for meter timing.
  expect(l - r).toBeGreaterThan(10);
  expect(l - r).toBeLessThan(15);
  // A mono block still plays the same in both speakers.
  await page.getByTestId('hear-it-play').click();
  await dropBlock(page, 'util.gain', 300, 350);
  await page.locator('[data-testid^="node-gain"]').first().click();
  await expect(page.getByTestId('hear-it')).toHaveAttribute('data-stereo', 'no');
});
