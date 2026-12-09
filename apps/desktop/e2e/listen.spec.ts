/**
 * Simulator tab, Headphones: one of the pedal's outputs in both ears. A patch wired to Output Left only plays
 * in the left ear in stereo; "Left output in both ears" puts it in both; "Right output in both ears" plays the
 * silent right output. The choice is remembered.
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

test('Headphones: hear the left or right output in both ears', async ({ page }) => {
  await buildInputGainOutput(page); // Input -> Gain -> Output Left only
  await page.getByRole('tab', { name: 'Simulator' }).click();
  const pick = page.getByTestId('listen-mode');
  await expect(pick).toHaveValue('stereo');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('■ Stop');

  const stereo = await settledEars(page);
  console.log('stereo', stereo);
  expect(stereo[0]).toBeGreaterThan(-30);
  expect(stereo[1]).toBeLessThan(-90);

  await pick.selectOption('left');
  const left = await settledEars(page);
  console.log('left', left);
  expect(left[0]).toBeGreaterThan(-30);
  expect(Math.abs(left[1] - left[0])).toBeLessThan(1);

  await pick.selectOption('right');
  const right = await settledEars(page);
  console.log('right', right);
  expect(right[0]).toBeLessThan(-90);
  expect(right[1]).toBeLessThan(-90);

  await pick.selectOption('left');
  await page.reload();
  await page.getByRole('tab', { name: 'Simulator' }).click();
  await expect(page.getByTestId('listen-mode')).toHaveValue('left');
});
