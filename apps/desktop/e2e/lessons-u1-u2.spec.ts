/**
 * Quality gate 8: complete every Unit 1 and Unit 2 lesson by following only its own steps through the real UI
 * (Play, clicking blocks, dragging sliders, the Type dropdown, dragging the Pot -> Amount wire, turning Pot 1).
 * Where a step says "listen", the simulator's real output level is checked too.
 */
import { expect, test, type Page } from '@playwright/test';
import { loopMaxDb, openApp, pickSource, port, sample, wire } from './helpers.ts';

async function startLesson(page: Page, id: string, title: string) {
  await openApp(page);
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId(`lesson-${id}`).click();
  await expect(page.getByTestId('lesson-card')).toContainText(title);
  await expect(page.getByTestId('lesson-problems')).toHaveCount(0);
}

const stepIs = (page: Page, id: string) =>
  expect(page.locator('.lesson-body')).toHaveAttribute('data-step', id);

const next = (page: Page) => page.getByTestId('lesson-next');

/** Step "play": press "Play my pedal" (top bar, visible on every tab), then Next. */
async function playStep(page: Page) {
  await stepIs(page, 'play');
  await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', 'transport.play');
  await expect(next(page)).toBeDisabled();
  await expect(page.getByTestId('play')).toBeVisible();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');
  await expect(next(page)).toBeEnabled();
  await next(page).click();
}

/** Drag a setting's slider in the inspector with the mouse to `frac` of its track (0 = left, 1 = right). */
async function dragSlider(page: Page, label: string, frac: number) {
  const slider = page.getByRole('slider', { name: label, exact: true });
  // Like a person, scroll the Settings panel until the slider is on screen.
  await slider.scrollIntoViewIfNeeded();
  const b = (await slider.boundingBox())!;
  const y = b.y + b.height / 2;
  const x = b.x + Math.max(-20, Math.min(b.width + 20, frac * b.width));
  const now = Number(await slider.inputValue()) / Number((await slider.getAttribute('max')) ?? 1000);
  await page.mouse.move(b.x + 8 + now * (b.width - 16), y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.up();
}

/**
 * Drag a slider until its value box reads a value in [lo, hi], adjusting like a person would (too far left:
 * drag further right, and so on). Returns the value reached.
 */
async function slideInto(page: Page, label: string, unit: string, lo: number, hi: number) {
  let a = -0.1;
  let b = 1.1;
  for (let i = 0; i < 14; i++) {
    const f = (a + b) / 2;
    await dragSlider(page, label, f);
    const v = await shown(page, label, unit);
    if (v >= lo && v <= hi) return v;
    if (v < lo) a = f;
    else b = f;
  }
  throw new Error(`could not drag ${label} into [${lo}, ${hi}]`);
}

/** The number shown in a setting's value box. */
async function shown(page: Page, label: string, unit: string): Promise<number> {
  return Number(await page.getByLabel(`${label} value in ${unit}`).inputValue());
}

async function finish(page: Page, id: string, lastStep: number) {
  await stepIs(page, 'done');
  await expect(next(page)).toHaveText('Finish');
  await next(page).click();
  await expect(page.getByTestId('lesson-finished')).toBeVisible();
  const progress = await page.evaluate(() => localStorage.getItem('fxstudio.lessonProgress'));
  expect(JSON.parse(progress!)[id]).toEqual({ step: lastStep, done: true });
  await expect(page.getByTestId('lesson-problems')).toHaveCount(0);
}

/**
 * Loudest output over a whole loop of the Simulator's default sound (the built-in 4 s guitar riff, peak
 * -6.02 dBFS), after letting a change settle.
 */
async function settledPeak(page: Page): Promise<number> {
  await page.waitForTimeout(400);
  return loopMaxDb(page.getByTestId('out-meter'));
}

test('u1-l2 Louder and quieter', async ({ page }) => {
  await startLesson(page, 'u1-l2-gain', 'Louder and quieter');
  await playStep(page);
  const loud = await settledPeak(page);

  await stepIs(page, 'meet-gain');
  await page.getByTestId('node-gain').click();
  await expect(page.getByRole('slider', { name: 'Amount', exact: true })).toBeVisible();
  expect(await shown(page, 'Amount', 'dB')).toBe(0);
  await next(page).click();

  await stepIs(page, 'quieter');
  await expect(next(page)).toBeDisabled();
  await slideInto(page, 'Amount', 'dB', -18, -12);
  expect(await shown(page, 'Amount', 'dB')).toBeLessThanOrEqual(-12);
  await expect(next(page)).toBeEnabled();
  const quiet = await settledPeak(page);
  console.log(`u1-l2: 0 dB -> ${loud} dBFS; ${await shown(page, 'Amount', 'dB')} dB -> ${quiet} dBFS`);
  expect(quiet).toBeLessThan(loud - 11);
  await next(page).click();

  await stepIs(page, 'back-to-zero');
  await slideInto(page, 'Amount', 'dB', -1, 1);
  const v = await shown(page, 'Amount', 'dB');
  expect(v).toBeGreaterThanOrEqual(-1);
  expect(v).toBeLessThanOrEqual(1);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await finish(page, 'u1-l2-gain', 4);
});

test('u1-l3 When louder breaks', async ({ page }) => {
  await startLesson(page, 'u1-l3-clipping', 'When louder breaks');
  await playStep(page);

  await stepIs(page, 'boost');
  await page.getByTestId('node-gain').click();
  await dragSlider(page, 'Amount', 1.2); // all the way up
  expect(await shown(page, 'Amount', 'dB')).toBe(12);
  await expect(next(page)).toBeEnabled();
  const peak = await settledPeak(page);
  const clip = await page.getByRole('meter', { name: 'Output level' }).getAttribute('class');
  console.log(`u1-l3: Amount +12 dB on the default guitar riff -> peak ${peak} dBFS, meter "${clip}"`);
  await next(page).click();

  await stepIs(page, 'why');
  await next(page).click();

  await stepIs(page, 'back-off');
  await slideInto(page, 'Amount', 'dB', -6, 0);
  expect(await shown(page, 'Amount', 'dB')).toBeLessThanOrEqual(0);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await finish(page, 'u1-l3-clipping', 4);
});

test('u1-l4 Put it on a pot', async ({ page }) => {
  await startLesson(page, 'u1-l4-knobs', 'Put it on a pot');
  await playStep(page);

  await stepIs(page, 'meet-pot');
  await page.getByTestId('node-pot').click();
  await expect(page.locator('.inspector-head h3')).toHaveText('Pot');
  await next(page).click();

  await stepIs(page, 'wire-it');
  await expect(next(page)).toBeDisabled();
  // "Drag from the dot on the right of Pot (labelled Out) to the Amount dot" on Gain.
  await expect(page.getByTestId('node-pot')).toContainText('Out');
  await expect(page.getByTestId('node-gain')).toContainText('Amount');
  await wire(page, port(page, 'pot', 'out', 'out'), port(page, 'gain', 'in', 'amount'));
  await page.getByTestId('node-gain').click();
  await expect(page.getByTestId('bound-amount')).toContainText('Controlled by Pot');
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'turn-it');
  await page.getByTestId('tab-sim').click();
  const knob = page.getByRole('slider', { name: 'Pot 1' });
  await expect(knob).toBeVisible();
  const k = (await knob.boundingBox())!;
  const drag = async (dy: number) => {
    await page.mouse.move(k.x + k.width / 2, k.y + k.height / 2);
    await page.mouse.down();
    await page.mouse.move(k.x + k.width / 2, k.y + k.height / 2 + dy, { steps: 10 });
    await page.mouse.up();
  };
  await drag(-200); // all the way up
  const up = await settledPeak(page);
  await drag(300); // all the way down
  const down = await settledPeak(page);
  console.log(`u1-l4: Pot 1 up -> ${up} dBFS, down -> ${down} dBFS`);
  expect(up).toBeGreaterThan(-13);
  expect(down).toBeLessThan(up - 30);
  await next(page).click();

  await finish(page, 'u1-l4-knobs', 4);
});

test('u2-l1 Wobble the volume', async ({ page }) => {
  await startLesson(page, 'u2-l1-tremolo', 'Wobble the volume');
  await playStep(page);

  await stepIs(page, 'faster');
  await page.getByTestId('node-trem').click();
  await slideInto(page, 'Speed', 'Hz', 8, 12);
  expect(await shown(page, 'Speed', 'Hz')).toBeGreaterThanOrEqual(8);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'deeper');
  // Measurement aid (not a lesson step): a steady tone, so the wobble isn't mixed up with the riff's notes.
  await pickSource(page, 'test:sine');
  await dragSlider(page, 'Depth', 1.2);
  expect(await shown(page, 'Depth', '%')).toBe(100);
  await expect(next(page)).toBeEnabled();
  await page.waitForTimeout(400);
  const wobble = await sample(page.getByTestId('out-meter'), 30, 37);
  await next(page).click();

  await stepIs(page, 'none');
  await dragSlider(page, 'Depth', -0.2);
  expect(await shown(page, 'Depth', '%')).toBe(0);
  await expect(next(page)).toBeEnabled();
  await page.waitForTimeout(400);
  const still = await sample(page.getByTestId('out-meter'), 15, 37);
  const swing = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
  console.log(`u2-l1: depth 100% swings ${swing(wobble)} dB; depth 0% swings ${swing(still)} dB`);
  expect(swing(wobble)).toBeGreaterThan(10);
  expect(swing(still)).toBeLessThan(0.5);
  await next(page).click();

  await stepIs(page, 'lfo');
  await next(page).click();
  await finish(page, 'u2-l1-tremolo', 5);
});

test('u2-l2 Echo, echo', async ({ page }) => {
  await startLesson(page, 'u2-l2-delay', 'Echo, echo');
  await expect(page.getByTestId('node-mix')).toContainText('Dry/Wet Mixer');
  await playStep(page);

  await stepIs(page, 'short');
  await page.getByTestId('node-delay').click();
  await slideInto(page, 'Time', 'ms', 100, 150);
  expect(await shown(page, 'Time', 'ms')).toBeLessThanOrEqual(150);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'long');
  await slideInto(page, 'Time', 'ms', 400, 500);
  expect(await shown(page, 'Time', 'ms')).toBeGreaterThanOrEqual(400);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'repeats');
  await slideInto(page, 'Feedback', '%', 70, 85);
  expect(await shown(page, 'Feedback', '%')).toBeGreaterThanOrEqual(70);
  await expect(next(page)).toBeEnabled();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');
  await next(page).click();

  await finish(page, 'u2-l2-delay', 4);
});

test('u2-l3 Darker and brighter', async ({ page }) => {
  await startLesson(page, 'u2-l3-tone', 'Darker and brighter');
  await playStep(page);

  await stepIs(page, 'darker');
  await page.getByTestId('node-tone').click();
  const type = page.locator('#param-mode');
  await expect(type.locator('option:checked')).toHaveText('Low-pass (darker)');
  await slideInto(page, 'Cutoff', 'Hz', 300, 500);
  expect(await shown(page, 'Cutoff', 'Hz')).toBeLessThanOrEqual(500);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'thinner');
  await expect(next(page)).toBeDisabled();
  await type.selectOption({ label: 'High-pass (thinner)' });
  await slideInto(page, 'Cutoff', 'Hz', 800, 2000);
  expect(await shown(page, 'Cutoff', 'Hz')).toBeGreaterThanOrEqual(800);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await finish(page, 'u2-l3-tone', 3);
});

test('u2-l4 Boost and overdrive', async ({ page }) => {
  await startLesson(page, 'u2-l4-boost-drive', 'Boost and overdrive');
  await playStep(page);

  await stepIs(page, 'clean');
  await page.getByTestId('node-drive').click();
  await dragSlider(page, 'Drive', -0.2);
  expect(await shown(page, 'Drive', 'dB')).toBe(0);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'crunch');
  await slideInto(page, 'Drive', 'dB', 24, 30);
  expect(await shown(page, 'Drive', 'dB')).toBeGreaterThanOrEqual(24);
  await expect(next(page)).toBeEnabled();
  await next(page).click();

  await stepIs(page, 'level');
  const before = await settledPeak(page);
  await slideInto(page, 'Level', 'dB', -18, -12);
  expect(await shown(page, 'Level', 'dB')).toBeLessThanOrEqual(-12);
  await expect(next(page)).toBeEnabled();
  const after = await settledPeak(page);
  console.log(`u2-l4: Level -> ${await shown(page, 'Level', 'dB')} dB: ${before} -> ${after} dBFS`);
  expect(after).toBeLessThan(before - 5);
  await next(page).click();

  await finish(page, 'u2-l4-boost-drive', 4);
});

test('starting a lesson while sound is already playing counts as having pressed Play', async ({ page }) => {
  await startLesson(page, 'u1-l2-gain', 'Louder and quieter');
  await playStep(page);
  // Next lesson, sound still playing: the "press Play" step is already done.
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId('lesson-u1-l3-clipping').click();
  await stepIs(page, 'play');
  await expect(page.getByTestId('play')).toHaveText('■ Stop');
  await expect(next(page)).toBeEnabled();
});
