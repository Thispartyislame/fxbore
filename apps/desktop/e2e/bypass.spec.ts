/**
 * "Whole pedal: On/Off" is the footswitch (ADR-028): the program reads ENABLE and, while off, plays the guitar
 * dry on each output. Input -> Gain -> Output Left leaves the right output silent while on; bypassed, the right
 * output plays the dry right input.
 */
import { expect, test, type Page } from '@playwright/test';
import { buildInputGainOutput } from './helpers.ts';

const ears = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __fxstudio: { earPeaksDb(): [number, number] | null } }).__fxstudio.earPeaksDb(),
  );

async function settledEars(page: Page): Promise<[number, number]> {
  await page.waitForTimeout(600);
  let best: [number, number] = [-Infinity, -Infinity];
  for (let i = 0; i < 6; i++) {
    const e = (await ears(page))!;
    best = [Math.max(best[0], e[0]), Math.max(best[1], e[1])];
    await page.waitForTimeout(150);
  }
  return best;
}

test('Whole pedal: Off plays the guitar dry; On brings the effect back', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByRole('tab', { name: 'Simulator' }).click();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('■ Stop');
  const bypass = page.getByTestId('bypass');
  await expect(bypass).toHaveText('Whole pedal: On');

  const on = await settledEars(page);
  console.log('on', on);
  expect(on[0]).toBeGreaterThan(-30);
  expect(on[1]).toBeLessThan(-90);

  await bypass.click();
  await expect(bypass).toHaveText('Whole pedal: Off');
  const off = await settledEars(page);
  console.log('off', off);
  expect(off[0]).toBeGreaterThan(-30);
  expect(off[1]).toBeGreaterThan(-30);

  await bypass.click();
  await expect(bypass).toHaveText('Whole pedal: On');
  await page.waitForTimeout(400);
  const back = await settledEars(page);
  console.log('back on', back);
  expect(back[1]).toBeLessThan(-90);
});
