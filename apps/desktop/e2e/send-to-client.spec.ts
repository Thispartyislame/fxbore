/**
 * "Send to a client…" (ADR-027): the Simulator tab's button opens a dialog (name, notes, the words beside each
 * control, what the client gets), and "Save player file…" saves `renderPlayerHtml(payload)` as
 * "<name> - test player.html".
 *
 * The page is A4's real `renderPlayerHtml`. The test checks the payload the app built (dev hook
 * `lastPlayerPayload`), that the saved file carries exactly it in <script type="application/json">, and that the
 * file opens from disk (file://) as a working player. A renderer that refuses the payload is shown in the dialog.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { PlayerPayload } from '@fxstudio/contracts';
import { downloadText, dropBlock, openApp } from './helpers.ts';

type Hook = {
  lastPlayerPayload(): PlayerPayload | null;
  renderPlayer(p: PlayerPayload): string;
  setPlayerRenderer(r: ((p: PlayerPayload) => string) | null): void;
};

const lastPayload = (page: Page) =>
  page.evaluate(() => (window as unknown as { __fxstudio: Hook }).__fxstudio.lastPlayerPayload());

test('Awkward Teen Phase: send to a client builds the right payload and saves the player file', async ({
  page,
  context,
}) => {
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
  await expect(page.getByTestId('home')).toBeHidden();
  await page.getByTestId('tab-sim').click();

  // The pedal as the user left it: Switch 1 on, the footswitch off.
  await page.getByTestId('switch-0').click();
  await page.getByTestId('bypass').click();

  const button = page.getByTestId('send-client');
  await expect(button).toBeEnabled();
  await expect(button).toHaveText('Send to a client…');
  await button.click();
  const dialog = page.getByTestId('send-client-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('send-client-title')).toBeFocused();
  await expect(page.getByTestId('send-client-title')).toHaveValue('Awkward Teen Phase');
  // Not in Learn mode: no extra line.
  await expect(page.getByTestId('send-client-learn')).toHaveCount(0);

  // The recipe's words for its 9 controls; Pot 6, Switches 4-5 and Tap unused.
  const rows = page.getByTestId('send-client-labels').locator('label');
  await expect(rows).toHaveCount(9);
  await expect(page.getByTestId('send-client-label-pot-0')).toHaveValue('Phaser speed');
  await expect(page.getByTestId('send-client-label-switch-2')).toHaveValue(
    'Phaser stages: off 4 (classic), on 8 (deep)',
  );
  await expect(page.getByTestId('send-client-label-footswitch')).toHaveValue('The whole effect on or off');
  await expect(page.getByTestId('send-client-unused')).toHaveText(
    'Shown as not used: Pot 6, Switch 4, Switch 5 and Tap.',
  );
  await expect(page.getByTestId('send-client-included')).toContainText(
    'Pots 1–6, Switches 1–5, Tap and the footswitch',
  );
  await expect(page.getByTestId('send-client-included')).toContainText(
    'built-in sounds, their own audio file, or live guitar',
  );
  await expect(page.getByTestId('send-client-included')).toContainText('left or right, and an output meter');
  await expect(page.getByTestId('send-client-private')).toHaveText(
    'They get the sound only: your patch design and code stay with you.',
  );

  // Esc closes without saving.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await lastPayload(page)).toBeNull();
  await button.click();
  await expect(dialog).toBeVisible();

  // Edit: a note (plain text, markup stays literal), a new label, and Pot 5 left empty (shown unused).
  const notes = 'Listen for the <b>swirl</b> when Switch 1 is on.\nThen try Pot 2.';
  await page.getByTestId('send-client-notes').fill(notes);
  await page.getByTestId('send-client-label-pot-1').fill('Sweep width');
  await page.getByTestId('send-client-label-pot-4').fill('');
  await expect(page.getByTestId('send-client-unused')).toContainText('Pot 5');

  // A refused payload (A4's PlayerPayloadError) is explained in the dialog, which stays open.
  await page.evaluate(() =>
    (window as unknown as { __fxstudio: Hook }).__fxstudio.setPlayerRenderer(() => {
      const e = new Error('The program in this file is damaged.');
      e.name = 'PlayerPayloadError';
      throw e;
    }),
  );
  await page.getByTestId('send-client-save').click();
  await expect(page.getByTestId('send-client-error')).toHaveText(
    "The test player file couldn't be made: The program in this file is damaged.",
  );
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as unknown as { __fxstudio: Hook }).__fxstudio.setPlayerRenderer(null));

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('send-client-save').click(),
  ]);
  expect(dl.suggestedFilename()).toBe('Awkward Teen Phase - test player.html');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('notice')).toContainText(
    'Saved. Send this file to your client: it opens in Chrome or Edge, no install.',
  );

  const p = (await lastPayload(page))!;
  expect(p.playerVersion).toBe(1);
  expect(p.title).toBe('Awkward Teen Phase');
  expect(p.notes).toBe(notes);
  expect(p.sampleRate).toBe(48000);
  expect(Number.isNaN(Date.parse(p.exportedAt))).toBe(false);
  expect(p.digest).toMatch(/^[0-9a-f]{64}$/);
  expect(p.initialControls).toEqual({
    pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
    switches: [true, false, false, false, false],
    tap: false,
    enabled: false,
  });
  expect(p.usesLeds).toBe(false);
  expect(p.controls.map((c) => c.label)).toEqual([
    'Phaser speed',
    'Sweep width',
    'Tremolo speed',
    'Tremolo depth (all the way up chops the sound to silence)',
    'Tremolo on or off',
    'Phaser slow or fast (fast is 4 times quicker)',
    'Phaser stages: off 4 (classic), on 8 (deep)',
    'The whole effect on or off',
  ]);
  expect(p.controls[1]!.control).toEqual({ kind: 'pot', index: 1 });
  expect(p.controls.some((c) => c.control.kind === 'pot' && c.control.index === 4)).toBe(false);

  // The saved file carries exactly this payload, as JSON in <script type="application/json">.
  const html = await downloadText(dl);
  const json = /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  expect(json).not.toBeNull();
  expect(JSON.parse(json![1]!)).toEqual(p);

  // And it opens from disk as a working player, with the labels and notes.
  const file = join(mkdtempSync(join(tmpdir(), 'fxstudio-send-')), dl.suggestedFilename());
  writeFileSync(file, html);
  const player = await context.newPage();
  const problems: string[] = [];
  player.on('pageerror', (e) => problems.push(e.message));
  await player.goto(pathToFileURL(file).href);
  await expect(player.getByTestId('play')).toBeEnabled();
  await expect(player.getByTestId('title')).toHaveText('Awkward Teen Phase');
  await expect(player.getByTestId('notes')).toHaveText(notes);
  await expect(player.getByTestId('pot-0')).toHaveAttribute('aria-label', 'Pot 1: Phaser speed');
  await expect(player.getByTestId('build')).toContainText(p.digest.slice(0, 12));
  await player.getByTestId('builtin').selectOption('test:sine');
  await player.getByTestId('play').click();
  await expect(player.getByTestId('play')).toHaveText('■ Stop');
  expect(problems).toEqual([]);
  await player.close();

  // The program is exactly what Export .hex writes.
  await page.getByTestId('tab-code').click();
  const [hexDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-hex').click()]);
  expect(await downloadText(hexDl)).toBe(p.programHex);
});

test("a patch that can't be built: the button is off and says why; Learn mode adds one line", async ({
  page,
}) => {
  await openApp(page);
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'io.output', 520, 120);
  await page.getByTestId('tab-sim').click();
  const button = page.getByTestId('send-client');
  await expect(button).toBeEnabled();
  await expect(page.getByTestId('send-client-why')).toContainText('open it in their browser');

  // Learn mode: the dialog explains what the player is in one line.
  await page.getByTestId('learn-toggle').click();
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('send-client').click();
  await expect(page.getByTestId('send-client-learn')).toHaveText(
    'The player is the Simulator in a file: the same chip program, playing on the same simulated chip.',
  );
  // A plain patch: only the footswitch is labelled; everything else shows as unused.
  await expect(page.getByTestId('send-client-labels').locator('label')).toHaveCount(1);
  await expect(page.getByTestId('send-client-label-footswitch')).toHaveValue('Effect on/off');
  await page.getByTestId('send-client-cancel').click();
  await expect(page.getByTestId('send-client-dialog')).toBeHidden();
  await page.getByTestId('learn-toggle').click();

  // Five tremolos need five LFOs; the chip has four.
  for (let k = 0; k < 5; k++) await dropBlock(page, 'mod.tremolo', 120 + 150 * k, 260 + 40 * k);
  await page.getByTestId('tab-sim').click();
  await expect(button).toBeDisabled();
  await expect(page.getByTestId('send-client-why')).toHaveText(
    "Fix the problems in your patch first: it can't be turned into a chip program yet.",
  );
});
