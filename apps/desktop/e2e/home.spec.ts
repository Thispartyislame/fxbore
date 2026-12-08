/**
 * The Home screen (main menu): shown on launch for returning users, reachable from the top bar at any time,
 * leaves and resumes lessons cleanly, and asks "Save first?" before anything replaces unsaved work.
 */
import { expect, test, type Page } from '@playwright/test';
import { downloadText, dropBlock, peaksOver, pickSource, setNumber } from './helpers.ts';

/** A returning user (welcome answered) who hasn't asked to skip Home. */
async function openReturning(page: Page, mode: 'beginner' | 'experienced' = 'experienced') {
  await page.addInitScript((m) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('fxstudio.learnMode', m);
      sessionStorage.setItem('seeded', '1');
    }
  }, mode);
  await page.goto('/');
}

const home = (page: Page) => page.getByTestId('home');
const card = (page: Page) => page.getByTestId('lesson-card');
const stepIs = (page: Page, id: string) =>
  expect(page.locator('.lesson-body')).toHaveAttribute('data-step', id);
const amount = (page: Page) => page.getByLabel('Amount value in dB');

test('Home shows on launch; Esc and "Back to the editor" leave it; the top-bar Home button brings it back', async ({
  page,
}) => {
  await openReturning(page);
  await expect(home(page)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'FXCore Studio', level: 1 })).toBeVisible();
  // No welcome question for a returning user.
  await expect(page.getByTestId('welcome')).toBeHidden();
  // The lesson list shows every lesson with its state, and a "Start here" card for the first one.
  await expect(page.getByTestId('home-lesson-u1-l1-signal-path')).toHaveAttribute('data-status', 'new');
  await expect(page.getByTestId('home-continue')).toHaveAttribute('data-lesson', 'u1-l1-signal-path');
  await expect(page.getByTestId('home-lessons-done')).toHaveText('0 of 8 done');
  await expect(page.getByTestId('home-recent-empty')).toBeVisible();

  // Keyboard: Escape goes to the editor; the Home button is reachable and opens Home again.
  await page.keyboard.press('Escape');
  await expect(home(page)).toBeHidden();
  await expect(page.getByTestId('palette-io.input')).toBeVisible();
  const btn = page.getByTestId('home-button');
  await expect(btn).toHaveText('Home');
  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(home(page)).toBeVisible();
  // Focus is inside Home (a modal), so Tab moves between its own buttons.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="home"]'))).toBe(true);
  await page.getByTestId('home-back').click();
  await expect(home(page)).toBeHidden();

  // Learn mode on Home is the same switch as in the top bar.
  await btn.click();
  await page.getByTestId('home-learn-mode').check();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('learn-toggle')).toHaveText('Learn mode: On');

  // "Next time, open straight to the editor" is remembered.
  await btn.click();
  await page.getByTestId('home-skip').check();
  await page.reload();
  await expect(page.getByTestId('palette-io.input')).toBeVisible();
  await expect(home(page)).toBeHidden();
  await btn.click();
  await expect(page.getByTestId('home-skip')).toBeChecked();
  await page.getByTestId('home-skip').uncheck();
  await page.reload();
  await expect(home(page)).toBeVisible();
});

test('Home from inside a lesson leaves it cleanly; Esc or Continue resumes the same step with your changes', async ({
  page,
}) => {
  await openReturning(page, 'beginner');
  await page.getByTestId('home-lesson-u1-l2-gain').click();
  await expect(home(page)).toBeHidden();
  await expect(card(page)).toContainText('Louder and quieter');
  await stepIs(page, 'play');
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('play').click();
  await page.getByTestId('lesson-next').click();
  await stepIs(page, 'meet-gain');
  await page.getByTestId('lesson-next').click();
  await stepIs(page, 'quieter');
  await page.getByTestId('node-gain').click();
  await setNumber(page, 'Amount value in dB', -15);
  await expect(page.getByTestId('lesson-next')).toBeEnabled();

  // Go Home: the lesson card, its highlight ring and the sound stop.
  await page.getByTestId('home-button').click();
  await expect(home(page)).toBeVisible();
  await expect(card(page)).toBeHidden();
  await expect(page.getByTestId('tour-ring')).toHaveCount(0);
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');
  await expect(page.getByTestId('home-continue')).toHaveAttribute('data-lesson', 'u1-l2-gain');
  await expect(page.getByTestId('home-continue-card')).toContainText('Continue where you left off');
  await expect(page.getByTestId('home-continue-card')).toContainText('Step 3 of 5');
  await expect(page.getByTestId('home-lesson-u1-l2-gain')).toHaveAttribute('data-status', 'started');
  await expect(page.getByTestId('home-lesson-u1-l2-gain')).toContainText('Step 3 of 5');

  // Esc: back to the lesson, same step, the learner's -15 dB still there, goal still met.
  await page.keyboard.press('Escape');
  await expect(home(page)).toBeHidden();
  await expect(card(page)).toContainText('Louder and quieter');
  await stepIs(page, 'quieter');
  await expect(page.getByTestId('lesson-step')).toHaveText('Step 3 of 5');
  await page.getByTestId('node-gain').click();
  await expect(amount(page)).toHaveValue('-15');
  await expect(page.getByTestId('lesson-next')).toBeEnabled();

  // Home again, then the big Continue button: same result.
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-continue').click();
  await stepIs(page, 'quieter');
  await page.getByTestId('node-gain').click();
  await expect(amount(page)).toHaveValue('-15');
  // "Reset step" still goes back to how the step began (0 dB), not to where the learner left.
  await page.getByTestId('lesson-reset').click();
  await page.getByTestId('node-gain').click();
  await expect(amount(page)).toHaveValue('0');

  // Progress survives a restart: Home offers to continue at step 3, and it opens there.
  await page.reload();
  await expect(home(page)).toBeVisible();
  await expect(page.getByTestId('home-continue-card')).toContainText('Step 3 of 5');
  await page.getByTestId('home-continue').click();
  await stepIs(page, 'quieter');
  await expect(page.getByTestId('lesson-problems')).toHaveCount(0);
});

test('unsaved changes: Home -> New patch asks "Save first?" (Cancel, Don\'t save, Save)', async ({
  page,
}) => {
  await openReturning(page);
  await expect(home(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(home(page)).toBeHidden();
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.gain', 420, 120);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Cancel: nothing changes, Home stays open; Esc in the question is Cancel too.
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-empty').click();
  const ask = page.getByTestId('save-first');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Save your patch first?');
  await expect(ask).toContainText('Untitled pedal');
  await expect(page.getByTestId('save-first-save')).toBeFocused();
  await page.getByTestId('save-first-cancel').click();
  await expect(ask).toBeHidden();
  await expect(home(page)).toBeVisible();
  await page.getByTestId('home-new-empty').click();
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toBeHidden();
  await expect(home(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(home(page)).toBeHidden();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Save: the patch is saved (a download in the browser), then replaced; it shows up under Recent.
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-thru').click();
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('save-first-save').click(),
  ]);
  const saved = JSON.parse(await downloadText(dl)) as { patch: { nodes: unknown[] } };
  expect(saved.patch.nodes).toHaveLength(2);
  await expect(home(page)).toBeHidden();
  await expect(page.getByTestId('node-input-1')).toBeVisible();
  await expect(page.getByTestId('node-output-1')).toBeVisible();
  await expect(page.getByTestId('node-gain-1')).toHaveCount(0);
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-recent')).toContainText('Untitled pedal');
  await expect(page.getByTestId('home-recent')).toContainText('Untitled-pedal.fxstudio');

  // A fresh patch has nothing unsaved: no question.
  await page.getByTestId('home-new-empty').click();
  await expect(ask).toBeHidden();
  await expect(page.locator('.react-flow__node')).toHaveCount(0);

  // Don't save: replaced straight away, nothing downloaded.
  await dropBlock(page, 'util.gain', 300, 200);
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-thru').click();
  await page.getByTestId('save-first-discard').click();
  await expect(home(page)).toBeHidden();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.getByTestId('node-gain-1')).toHaveCount(0);
  expect(downloads).toBe(0);

  // Recent: reopening the saved copy brings back Input + Gain (the fresh patch has nothing unsaved: no question).
  await page.getByTestId('home-button').click();
  await page
    .getByTestId('home-recent')
    .getByRole('button', { name: /^Untitled pedal/ })
    .click();
  await expect(home(page)).toBeHidden();
  await expect(page.getByTestId('node-gain-1')).toBeVisible();
});

test('New patch from Home: Input -> Output plays the sound straight through; Open… from Home works', async ({
  page,
}) => {
  await openReturning(page);
  await page.getByTestId('home-new-thru').click();
  await expect(home(page)).toBeHidden();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  // A new patch has no undo history and nothing unsaved.
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'test:sine'); // -12 dBFS test tone
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');
  await page.waitForTimeout(500);
  const peak = Math.max(...(await peaksOver(page.getByTestId('out-meter'), 600)));
  console.log(`New patch (Input -> Output), -12 dBFS sine in: ${peak} dBFS out`);
  expect(peak).toBeGreaterThan(-12.5);
  expect(peak).toBeLessThan(-11.5);

  // Going Home stops the sound.
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');

  // Open… from Home: the project replaces the canvas and Home closes.
  const project = await page.evaluate(() => {
    const w = window as unknown as {
      __fxstudio: { store: { getState(): { graph: { globals: { programName: string } } } } };
    };
    return w.__fxstudio.store.getState().graph.globals.programName;
  });
  expect(project).toBe('Untitled pedal');
  const file = {
    format: 'fxstudio',
    schemaVersion: 1,
    appVersion: '0.0.0',
    patch: {
      id: 'patch-1',
      schemaVersion: 1,
      nodes: [],
      edges: [],
      globals: { sampleRate: 48000, programName: 'From disk', delayMap: 'auto', lfoPins: {} },
    },
    ui: { viewport: { x: 0, y: 0, zoom: 1 } },
  };
  await page.getByTestId('home-open-file').setInputFiles({
    name: 'disk.fxstudio',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(home(page)).toBeHidden();
  await expect(page.locator('.program-name')).toHaveText('From disk');
});

test('Show the welcome again from Home: Esc keeps Home; "No, I\'m new" opens Lesson 1', async ({ page }) => {
  await openReturning(page);
  await page.getByTestId('home-welcome').click();
  await expect(page.getByTestId('welcome')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('welcome')).toBeHidden();
  await expect(home(page)).toBeVisible();
  await page.getByTestId('home-welcome').click();
  await page.getByRole('button', { name: /No, I.m new/ }).click();
  await expect(home(page)).toBeHidden();
  await expect(card(page)).toContainText('Sound goes in, sound comes out');
});

test('Home screenshot (deviceScaleFactor 2)', async ({ browser }) => {
  test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('fxstudio.learnMode', 'beginner');
    localStorage.setItem(
      'fxstudio.lessonProgress',
      JSON.stringify({
        'u1-l1-signal-path': { step: 3, done: true },
        'u1-l2-gain': { step: 4, done: true },
        'u1-l3-clipping': { step: 2, done: false },
      }),
    );
    localStorage.setItem('fxstudio.lastLesson', 'u1-l3-clipping');
  });
  await page.goto('/');
  await page.getByTestId('home-new-thru').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  await dl.path();
  await page.getByTestId('home-button').click();
  await expect(home(page)).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'docs/screenshot-home.png' });
  await page.getByTestId('home-new-empty').click();
  await dropBlock(page, 'util.gain', 300, 200);
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-thru').click();
  await expect(page.getByTestId('save-first')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshot-home-save-first.png' });
  await ctx.close();
});
