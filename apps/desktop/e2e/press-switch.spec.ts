/**
 * ADR-029: a Switch block in toggle mode flips on each press, so the virtual pedal shows its switch as a press
 * button (down only while held). Each press then changes the sound once: on, off, on. Measured on the real
 * emulator through what each ear hears (dev hook `earPeaksDb`).
 *
 * Patch: Input L -> Mixer Wet; Mixer -> Output Left; a toggle Switch block on Switch 1 wired into the Mixer's
 * Mix. Mix 0 % plays the dry input, which is unwired (silence); 100 % plays the wet input (the tone).
 */
import { expect, test, type Page } from '@playwright/test';
import { dropBlock, openApp, pickSource, port, wire } from './helpers.ts';

const ears = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __fxstudio: { earPeaksDb(): [number, number] | null } }).__fxstudio.earPeaksDb(),
  );

/** Left ear, loudest over about a second once settled. */
async function leftDb(page: Page): Promise<number> {
  await page.waitForTimeout(500);
  let best = -Infinity;
  for (let i = 0; i < 6; i++) {
    best = Math.max(best, (await ears(page))![0]);
    await page.waitForTimeout(120);
  }
  return best;
}

test('a toggle Switch block: each press of S1 turns the sound on, off, on', async ({ page }) => {
  await openApp(page);
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.mixer', 420, 120);
  await dropBlock(page, 'io.output', 720, 120);
  await dropBlock(page, 'control.switch', 120, 380);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'mixer-1', 'in', 'wet'));
  await wire(page, port(page, 'mixer-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await wire(page, port(page, 'switch-1', 'out', 'out'), port(page, 'mixer-1', 'in', 'mix'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);

  await page.getByTestId('tab-sim').click();
  // Momentary (the default): S1 is an on/off latch.
  const s1 = page.getByTestId('switch-0');
  await expect(s1).not.toHaveAttribute('data-press', 'yes');
  await s1.click();
  await expect(s1).toHaveAttribute('aria-pressed', 'true');

  // Toggle mode: S1 becomes a press button, and the latch that was on lets go.
  await page.getByTestId('node-switch-1').click();
  await page.locator('#param-mode').selectOption('toggle');
  await expect(s1).toHaveAttribute('data-press', 'yes');
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
  await expect(s1).toContainText('press');
  await expect(s1).toHaveAttribute(
    'title',
    /^Switch 1 is a press button: each press turns Dry\/Wet Mixer: Mix on or off, like stepping/,
  );
  for (const i of [1, 2, 3, 4])
    await expect(page.getByTestId(`switch-${i}`)).not.toHaveAttribute('data-press');

  await pickSource(page, 'test:sine'); // -12 dBFS
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-loaded', /.+/);
  const start = await leftDb(page);

  // A click is a press and a release: one flip each.
  await s1.click();
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
  const first = await leftDb(page);
  await s1.click();
  const second = await leftDb(page);
  // From the keyboard: Space down and up is one press.
  await s1.focus();
  await page.keyboard.down('Space');
  await expect(s1).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
  const third = await leftDb(page);
  // Held down with the mouse: one flip on the way down, nothing more while held or on the way up.
  const box = (await s1.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(s1).toHaveAttribute('aria-pressed', 'true');
  const held = await leftDb(page);
  await page.mouse.up();
  const released = await leftDb(page);
  console.log(
    `toggle S1: start ${start}, press ${first}, press ${second}, Space ${third}, held ${held}, released ${released} dBFS`,
  );
  expect(start).toBeLessThan(-90);
  expect(first).toBeGreaterThan(-13);
  expect(first).toBeLessThan(-11);
  expect(second).toBeLessThan(-90);
  expect(third).toBeGreaterThan(-13);
  expect(held).toBeLessThan(-90);
  expect(released).toBeLessThan(-90);
  await page.getByTestId('play').click();
});

test('a level-reading switch still latches: Awkward Teen Phase Switch 1', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('fxstudio.learnMode', 'experienced');
      localStorage.setItem('fxstudio.startScreen', 'home');
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto('/');
  await page.getByTestId('home-recipe-open-awkward-teen-phase').click();
  if (await page.getByTestId('save-first').isVisible()) await page.getByTestId('save-first-discard').click();
  await page.getByTestId('tab-sim').click();
  const s1 = page.getByTestId('switch-0');
  await expect(s1).toBeVisible();
  for (const i of [0, 1, 2, 3, 4])
    await expect(page.getByTestId(`switch-${i}`)).not.toHaveAttribute('data-press');
  await s1.click();
  await expect(s1).toHaveAttribute('aria-pressed', 'true');
  await s1.click();
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
});

test('Tap: a fast click still reaches the pedal, and the button lets go when it loses focus', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('tab-sim').click();
  // Record every change of the tap input, as the engine is sent it.
  await page.evaluate(() => {
    const w = window as unknown as {
      __fxstudio: { controls: { subscribe(f: (s: { controls: { tap: boolean } }) => void): void } };
      tapLog: boolean[];
      tapAt: number[];
    };
    w.tapLog = [];
    w.tapAt = [];
    w.__fxstudio.controls.subscribe((s) => {
      if (w.tapLog.at(-1) === s.controls.tap) return;
      w.tapLog.push(s.controls.tap);
      w.tapAt.push(performance.now());
    });
  });
  const log = () => page.evaluate(() => (window as unknown as { tapLog: boolean[] }).tapLog);
  const tap = page.getByTestId('tap');
  await tap.click(); // down and up within a millisecond or two
  await expect.poll(log).toEqual([true, false]);
  // Held long enough for the audio engine, which reads the controls once per block, to see it.
  const at = await page.evaluate(() => (window as unknown as { tapAt: number[] }).tapAt);
  expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(35);
  // Space held, then focus moves away (Tab): the tap lets go instead of sticking down.
  await tap.focus();
  await page.keyboard.down('Space');
  await expect(tap).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  await expect(tap).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.up('Space');
  expect(await log()).toEqual([true, false, true, false]);
});
