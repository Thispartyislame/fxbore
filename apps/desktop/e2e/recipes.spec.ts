/**
 * Example pedals (content/recipes): listed on Home with what their controls do, opened as a new unsaved patch
 * through the usual "Save first?" question, playable straight away, and never saved over the bundled file.
 */
import { expect, test, type Page } from '@playwright/test';
import { downloadText, dropBlock, peaksOver, pickSource } from './helpers.ts';

/** A returning user (welcome answered) who sees Home on launch. */
async function openReturning(page: Page) {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('fxstudio.learnMode', 'experienced');
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto('/');
}

const home = (page: Page) => page.getByTestId('home');
const ID = 'awkward-teen-phase';

/** Loudest and quietest meter readings over `ms` (the meter reports short-window peaks). */
async function levelRange(page: Page, ms: number) {
  const v = (await peaksOver(page.getByTestId('out-meter'), ms)).filter(Number.isFinite);
  return { max: Math.max(...v), min: Math.min(...v), n: v.length };
}

test('Home lists Awkward Teen Phase; Open asks "Save first?", loads it, plays it, Switch 1 brings in the tremolo', async ({
  page,
}) => {
  await openReturning(page);
  await expect(home(page)).toBeVisible();
  const item = page.getByTestId(`home-recipe-${ID}`);
  await expect(page.getByTestId('home-recipes')).toContainText('Example pedals');
  await expect(item.getByRole('heading', { name: 'Awkward Teen Phase' })).toBeVisible();
  await expect(item).toContainText('A swirling phaser');
  const list = page.getByTestId(`home-recipe-controls-${ID}`);
  await expect(list).toContainText('What the controls do');
  await expect(list.locator('dt')).toHaveText([
    'Pot 1',
    'Pot 2',
    'Pot 3',
    'Pot 4',
    'Pot 5',
    'Switch 1',
    'Switch 2',
    'Switch 3',
    'Footswitch',
  ]);
  await expect(list).toContainText('Tremolo on or off');

  // Unsaved work on the canvas: Open asks first. Cancel keeps it; Don't save replaces it.
  await page.keyboard.press('Escape');
  await expect(home(page)).toBeHidden();
  await dropBlock(page, 'util.gain', 300, 200);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await page.getByTestId('home-button').click();
  await page.getByTestId(`home-recipe-open-${ID}`).click();
  const ask = page.getByTestId('save-first');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Save your patch first?');
  await page.getByTestId('save-first-cancel').click();
  await expect(ask).toBeHidden();
  await expect(home(page)).toBeVisible();
  await page.getByTestId(`home-recipe-open-${ID}`).click();
  await page.getByTestId('save-first-discard').click();
  await expect(home(page)).toBeHidden();

  // The pedal is on the canvas: phaser, tremolo and mixer between Input and Output, named after the recipe.
  await expect(page.getByTestId('node-gain-1')).toHaveCount(0);
  for (const id of ['in', 'phaser', 'trem', 'mix', 'out'])
    await expect(page.getByTestId(`node-${id}`)).toBeVisible();
  await expect(page.locator('.program-name')).toHaveText('Awkward Teen Phase');
  // A fresh copy: no undo history, and it is not added to Recent (it is always on Home).
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-recent-empty')).toBeVisible();
  // Nothing changed yet, so opening it again asks nothing.
  await page.getByTestId(`home-recipe-open-${ID}`).click();
  await expect(ask).toBeHidden();
  await expect(home(page)).toBeHidden();

  // Beside the virtual pedal: the same "What the controls do" list.
  await page.getByTestId('tab-sim').click();
  const note = page.getByTestId('sim-recipe-controls');
  await expect(note).toBeVisible();
  await expect(note.locator('dt')).toHaveCount(9);
  await expect(note).toContainText('Phaser stages');

  // Play my pedal: sound comes out.
  await pickSource(page, 'test:sine'); // steady -12 dBFS tone, so only the tremolo moves the level
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');
  await page.waitForTimeout(600);
  const off = await levelRange(page, 2000);
  console.log(
    `Awkward Teen Phase, Switch 1 off: ${off.min.toFixed(1)}..${off.max.toFixed(1)} dBFS (${off.n} readings)`,
  );
  expect(off.max).toBeGreaterThan(-30);

  // Pot 4 (tremolo depth) all the way up, then Switch 1 on: the hard on/off tremolo chops the sound, so the
  // quietest readings drop far below anything the phaser alone does.
  await page.getByTestId('knob-3').focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('knob-3')).toHaveAttribute('aria-valuenow', '100');
  await page.getByTestId('switch-0').click();
  await expect(page.getByTestId('switch-0')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  const on = await levelRange(page, 2000);
  console.log(
    `Awkward Teen Phase, Switch 1 on: ${on.min.toFixed(1)}..${on.max.toFixed(1)} dBFS (${on.n} readings)`,
  );
  expect(on.min).toBeLessThan(off.min - 12);

  // Off again: back to the steady phaser.
  await page.getByTestId('switch-0').click();
  await page.waitForTimeout(300);
  const back = await levelRange(page, 1500);
  console.log(`Awkward Teen Phase, Switch 1 off again: ${back.min.toFixed(1)}..${back.max.toFixed(1)} dBFS`);
  expect(back.min).toBeGreaterThan(on.min + 12);
  await page.getByTestId('play').click();

  // Save makes a new file named after the pedal (a download in the browser): the bundled copy is untouched.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  expect(dl.suggestedFilename()).toBe('Awkward-Teen-Phase.fxstudio');
  const saved = JSON.parse(await downloadText(dl)) as { patch: { globals: { programName: string } } };
  expect(saved.patch.globals.programName).toBe('Awkward Teen Phase');

  // Any other patch loaded afterwards: the controls note goes away.
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-thru').click();
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('pedal')).toBeVisible();
  await expect(note).toHaveCount(0);
});

test('desktop app: saving an opened example pedal asks where to put it (Save as… dialog)', async ({
  page,
}) => {
  // A pretend desktop shell that only records the Save as… dialog (no pedal attached).
  await page.addInitScript(() => {
    const calls: { cmd: string; args: Record<string, unknown> }[] = [];
    const w = window as unknown as Record<string, unknown>;
    w.__fakeCalls = calls;
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'save_text_file')
          return `/home/me/${String(args.suggestedName)}.${String(args.extension)}`;
        if (cmd === 'list_volumes') return [];
        throw new Error(`unknown command ${cmd}`);
      },
    };
  });
  await openReturning(page);
  await page.getByTestId(`home-recipe-open-${ID}`).click();
  await expect(home(page)).toBeHidden();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('notice')).toContainText('Saved to /home/me/Awkward-Teen-Phase.fxstudio');
  const saves = await page.evaluate(() =>
    (
      window as unknown as { __fakeCalls: { cmd: string; args: Record<string, unknown> }[] }
    ).__fakeCalls.filter((c) => c.cmd === 'save_text_file'),
  );
  expect(saves).toHaveLength(1);
  expect(saves[0]!.args.suggestedName).toBe('Awkward-Teen-Phase');
  expect(String(saves[0]!.args.contents)).toContain('"programName": "Awkward Teen Phase"');
  // Now it is a saved file of the user's own, so it shows up under Recent with its new path.
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-recent')).toContainText('Awkward-Teen-Phase.fxstudio');
});

test('Example pedals screenshot, 1366x768 (deviceScaleFactor 2)', async ({ browser }) => {
  test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await openReturning(page);
  await expect(home(page)).toBeVisible();
  await page.getByTestId('home-recipes').scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'docs/screenshot-home-recipes.png' });
  // The same list beside the virtual pedal once the recipe is open (written only when asked for, to check it).
  const sim = process.env.RECIPE_SIM_SHOT;
  if (sim) {
    await page.getByTestId(`home-recipe-open-${ID}`).click();
    await page.getByTestId('tab-sim').click();
    await expect(page.getByTestId('sim-recipe-controls')).toBeVisible();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: sim });
  }
  await ctx.close();
});
