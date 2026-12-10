/**
 * Fixes from the 2026-12-10 bug hunt (simulator and editor), each driven through the real UI.
 */
import { expect, test, type Page } from '@playwright/test';
import { buildInputGainOutput, dropBlock, openApp, pickSource, setNumber } from './helpers.ts';

type Hook = {
  __fxstudio: {
    store: {
      getState(): {
        graph: {
          nodes: { id: string; type: string; params: Record<string, unknown> }[];
          globals: { programName: string };
        };
        load(g: unknown): void;
      };
    };
    controls: {
      getState(): {
        controls: { pots: number[]; switches: boolean[]; enabled: boolean };
        setPot(i: number, v: number): void;
        setEnabled(on: boolean): void;
      };
    };
    speakerPeakDb(): number | null;
  };
};

const controls = (page: Page) =>
  page.evaluate(() => (window as unknown as Hook).__fxstudio.controls.getState().controls);
const nodeIds = (page: Page) =>
  page.evaluate(() => (window as unknown as Hook).__fxstudio.store.getState().graph.nodes.map((n) => n.id));

/** A project file as text. */
function project(nodes: unknown[], extra: Record<string, unknown> = {}, edges: unknown[] = []): string {
  return JSON.stringify({
    format: 'fxstudio',
    schemaVersion: 1,
    appVersion: '0.0.0',
    patch: {
      id: 'p',
      nodes,
      edges,
      globals: { sampleRate: 48000, programName: 'Test file', lfoPins: {} },
      annotations: [],
    },
    snapshots: [],
    ui: { viewport: { x: 0, y: 0, zoom: 1 } },
    ...extra,
  });
}
const node = (id: string, type: string, x = 0) => ({
  id,
  type,
  typeVersion: 1,
  position: { x, y: 100 },
  params: {},
});

async function openText(page: Page, text: string, name = 'test.fxstudio', testId = 'open-file') {
  await page.getByTestId(testId).setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
}

/** A returning user who starts on Home. */
async function openWithHome(page: Page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'home');
    sessionStorage.setItem('seeded', '1');
  });
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible();
}

// ---------- Simulator ----------

test('opening an example pedal puts the pedal back to on, switches up and pots in the middle; "Bypassed" shows in the top bar', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('bypassed')).toHaveCount(0);
  await page.getByTestId('bypass').click();
  await page.getByTestId('switch-0').click();
  await page.getByTestId('knob-0').focus();
  await page.getByTestId('knob-0').press('Home');
  // Bypassed is plain to see from any tab, and one click turns the pedal back on.
  await page.getByTestId('tab-code').click();
  await expect(page.getByTestId('bypassed')).toBeVisible();
  await page.getByTestId('bypassed').click();
  await expect(page.getByTestId('bypassed')).toHaveCount(0);
  expect((await controls(page)).enabled).toBe(true);
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('bypass').click();
  await expect(page.getByTestId('bypassed')).toBeVisible();
  const before = await controls(page);
  expect(before.enabled).toBe(false);
  expect(before.pots[0]).toBe(0);

  await page.getByTestId('home-button').click();
  await page.getByTestId('home-recipe-open-awkward-teen-phase').click();
  await expect(page.getByTestId('home')).toBeHidden();
  const after = await controls(page);
  expect(after).toEqual({
    pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
  });
  await expect(page.getByTestId('bypassed')).toHaveCount(0);
});

test("A/B: switching sides never plays the old side with the new side's trim", async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -20);
  await page.getByTestId('tab-snapshots').click();
  await page.getByTestId('snap-save').click();
  await setNumber(page, 'Amount value in dB', 0);
  await page.getByTestId('ab-choice-b').selectOption({ label: 'Snapshot 1' });
  await page.getByTestId('ab-on').check();
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'test:sine');
  await page.getByTestId('tab-snapshots').click();
  await expect(page.getByTestId('ab-match')).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  await page.getByTestId('play').click();
  await page.getByTestId('ab-a').click();
  await expect(page.getByTestId('play')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(800);
  const speaker = () => page.evaluate(() => (window as unknown as Hook).__fxstudio.speakerPeakDb() ?? -999);
  const steady = await speaker();
  // A -> B: read what reaches the speakers every few ms for 700 ms.
  await page.getByTestId('ab-b').click();
  const trace: number[] = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 700) {
    trace.push(await speaker());
    await page.waitForTimeout(10);
  }
  console.log(`A/B: steady ${steady.toFixed(1)} dBFS; after A -> B max ${Math.max(...trace).toFixed(1)}`);
  // Before the fix, A (20 dB louder) played untrimmed for 150 ms+: readings near -12 dBFS against -32.
  expect(Math.max(...trace)).toBeLessThan(steady + 2);
});

test('A/B with another patch file made for 44.1 kHz plays it at 44.1 kHz', async ({ page }) => {
  await buildInputGainOutput(page);
  const download = page.waitForEvent('download');
  await page.getByTestId('save').click();
  const text = (await import('node:fs')).readFileSync((await (await download).path())!, 'utf8');
  const other = JSON.parse(text) as { patch: { globals: { sampleRate: number; programName: string } } };
  other.patch.globals.sampleRate = 44100;
  other.patch.globals.programName = 'At 44.1';
  await page.getByTestId('tab-snapshots').click();
  await page.getByTestId('ab-file-b').setInputFiles({
    name: 'other.fxstudio',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(other)),
  });
  await page.getByTestId('ab-on').check();
  await page.getByTestId('play').click();
  await page.getByTestId('ab-b').click();
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-rate', '44100', { timeout: 10_000 });
  await page.getByTestId('tab-snapshots').click();
  await page.getByTestId('ab-a').click();
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-rate', '48000', { timeout: 10_000 });
});

// ---------- Editor: files ----------

test('a damaged project file is refused with a plain message; the app keeps working and Recent skips it', async ({
  page,
}) => {
  await openApp(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const noParams = { id: 'gain-1', type: 'util.gain', typeVersion: 1, position: { x: 0, y: 0 } };
  await openText(page, project([noParams]), 'damaged.fxstudio');
  await expect(page.getByTestId('notice')).toContainText('damaged');
  await expect(page.getByTestId('palette-io.input')).toBeVisible();
  await openText(page, project([null]), 'damaged2.fxstudio');
  await expect(page.getByTestId('palette-io.input')).toBeVisible();
  expect(errors).toEqual([]);
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-recent-empty')).toBeVisible();
});

test('if the editor still breaks, it shows "Something went wrong" with a way back, not a blank window', async ({
  page,
}) => {
  await openApp(page);
  page.on('pageerror', () => undefined);
  // Put a broken patch straight into the store (past the file checks), as a bug elsewhere might.
  await page.evaluate(() =>
    (window as unknown as Hook).__fxstudio.store.getState().load({
      id: 'p',
      nodes: [{ id: 'x', type: 'util.gain', typeVersion: 1, params: {} }],
      edges: [],
      globals: { sampleRate: 48000, programName: 'Broken', lfoPins: {} },
      annotations: [],
    }),
  );
  await expect(page.getByTestId('crash')).toBeVisible();
  await page.getByTestId('crash-recover').click();
  await expect(page.getByTestId('crash')).toHaveCount(0);
  await expect(page.getByTestId('palette-io.input')).toBeVisible();
  expect(await nodeIds(page)).toEqual([]);
});

test('a file from a newer version: "Save first?" offers no Save, and nothing is written', async ({
  page,
}) => {
  await openApp(page);
  await openText(
    page,
    project([node('in', 'io.input')], { schemaVersion: 99, futureField: 1 }),
    'new.fxstudio',
  );
  await expect(page.getByTestId('save')).toBeDisabled();
  await dropBlock(page, 'util.gain', 400, 200);
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-new-empty').click();
  await expect(page.getByTestId('save-first')).toBeVisible();
  await expect(page.getByTestId('save-first-save')).toHaveCount(0);
  await expect(page.getByTestId('save-first-readonly')).toContainText('newer version');
  await page.getByTestId('save-first-cancel').click();
  await expect(page.getByTestId('save-first')).toBeHidden();
  expect(downloads).toBe(0);

  // A lesson replaces the canvas with its own patch: that one can be saved.
  await page.keyboard.press('Escape');
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId('lesson-u1-l2-gain').click();
  await page.getByTestId('save-first-discard').click();
  await expect(page.getByTestId('lesson-card')).toBeVisible();
  await expect(page.getByTestId('save')).toBeEnabled();
});

test('a block this version does not know: the inspector explains it and can delete it', async ({ page }) => {
  await openApp(page);
  await openText(
    page,
    project([node('in', 'io.input'), node('weird', 'fx.unknown', 300), node('out', 'io.output', 600)]),
  );
  await expect(page.getByTestId('notice')).toContainText("doesn't know");
  await page.getByTestId('node-weird').click();
  await expect(page.getByTestId('inspector-missing')).toContainText(/isn.t in this version/);
  await page.getByTestId('inspector-missing-delete').click();
  expect(await nodeIds(page)).toEqual(['in', 'out']);
});

test('opening a file during a lesson ends the lesson, so "Reset step" cannot wipe the file', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId('lesson-u1-l2-gain').click();
  await expect(page.getByTestId('lesson-card')).toBeVisible();
  await openText(page, project([node('d', 'time.delay')]), 'mine.fxstudio');
  await expect(page.getByTestId('lesson-card')).toHaveCount(0);
  expect(await nodeIds(page)).toEqual(['d']);
});

// ---------- Editor: keys and fields ----------

test('Delete and Ctrl+Z do nothing to the hidden patch while Home is showing', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(200);
  expect(await nodeIds(page)).toEqual(['input-1', 'gain-1', 'output-1']);
  // Undo would take the last wire away.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const edges = await page.evaluate(
    () =>
      (
        window as unknown as { __fxstudio: { store: { getState(): { graph: { edges: unknown[] } } } } }
      ).__fxstudio.store.getState().graph.edges.length,
  );
  expect(edges).toBe(2);
});

test('number boxes: clearing one puts the value back; a whole-number setting is rounded', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -12);
  const box = page.getByLabel('Amount value in dB');
  await box.fill('');
  await page.getByTestId('node-input-1').click();
  await page.getByTestId('node-gain-1').click();
  await expect(page.getByLabel('Amount value in dB')).toHaveValue('-12');

  await dropBlock(page, 'control.pot', 420, 320);
  await page.getByTestId('node-pot-1').click();
  const index = page.getByLabel(/^Pot number value/);
  await index.fill('2.5');
  await index.press('Enter');
  await expect(index).toHaveValue('3');
});

test('the pedal can be renamed, and the top bar shows the new name', async ({ page }) => {
  await openApp(page);
  const name = page.getByTestId('pedal-name');
  await name.fill('Lo-fi dream');
  await name.press('Enter');
  await expect(page.locator('.program-name')).toHaveText('Lo-fi dream');
  await name.fill('');
  await name.press('Enter');
  await expect(name).toHaveValue('Lo-fi dream');
});

test('the Lessons menu works from the keyboard: arrows move, Escape closes, Tab leaves', async ({ page }) => {
  await openApp(page);
  const btn = page.getByTestId('lessons-menu');
  await btn.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByTestId('lesson-u1-l1-signal-path')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('lesson-u1-l1-signal-path')).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(btn).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  for (let i = 0; i < 30 && (await page.getByRole('menu').count()) > 0; i++) await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('"Show the welcome again" then Cancel at "Save first?" leaves Learn mode as it was', async ({
  page,
}) => {
  await openApp(page);
  await dropBlock(page, 'util.gain', 300, 200);
  await page.getByTestId('home-button').click();
  await page.getByTestId('home-welcome').click();
  await page.getByRole('button', { name: /I’m new to this/ }).click();
  await expect(page.getByTestId('save-first')).toBeVisible();
  await page.getByTestId('save-first-cancel').click();
  await expect(page.getByTestId('learn-toggle')).toHaveText('Learn mode: Off');
  expect(await page.evaluate(() => localStorage.getItem('fxstudio.learnMode'))).toBe('experienced');
});

test('Home shows which build this is', async ({ page }) => {
  await openWithHome(page);
  await expect(page.getByTestId('home-build')).toHaveText(
    /^Version \d+\.\d+\.\d+, build ([0-9a-f]{4,}|unknown)/,
  );
});

test('a block preview keeps its own controls: the virtual pedal does not reach it', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -20);
  // The patch played first, so the top bar's engine exists when the preview takes it over.
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('hear-it-mine').check();
  await page.getByTestId('hear-it-source').selectOption('test:sine'); // a steady level
  await page.getByTestId('hear-it-play').click();
  const hear = page.getByTestId('hear-it');
  await expect(hear).toHaveAttribute('data-state', 'after');
  await page.waitForTimeout(800);
  const level = async () => Number(await hear.getAttribute('data-peak-db'));
  const before = await level();
  // "Whole pedal: Off" on the virtual pedal (as from the Simulator tab) must not bypass the preview.
  await page.evaluate(() => (window as unknown as Hook).__fxstudio.controls.getState().setEnabled(false));
  await page.waitForTimeout(800);
  const after = await level();
  console.log(`preview: ${before.toFixed(1)} dBFS, after Whole pedal Off: ${after.toFixed(1)} dBFS`);
  expect(Math.abs(after - before)).toBeLessThan(3);
});
