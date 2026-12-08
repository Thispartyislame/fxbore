/**
 * Every setting on a pot or a switch (ADR-019), through the real UI and the real emulator in the AudioWorklet:
 * a choice (Resonant Filter Type) on a pot and on a switch, a boost (Shelf Boost/Cut) above 0 dB on a pot, and
 * a Pot block wired into a choice, then unwired.
 */
import { expect, test, type Page } from '@playwright/test';
import { dropBlock, openApp, peaksOver, pickSource, port, setNumber, wire } from './helpers.ts';

async function inputBlockOutput(page: Page, type: string, id: string) {
  await openApp(page);
  await dropBlock(page, 'io.input', 120, 160);
  await dropBlock(page, type, 420, 160);
  await dropBlock(page, 'io.output', 760, 160);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, id, 'in', 'in'));
  await wire(page, port(page, id, 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
}

async function instructionsUsed(page: Page): Promise<number> {
  await page.getByTestId('tab-resources').click();
  const t = await page.getByTestId('meter-instructions-value').textContent();
  return Number(t!.split('/')[0]!.trim());
}

async function playSine(page: Page) {
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'test:sine');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-loaded', /.+/);
}

async function steadyPeak(page: Page): Promise<number> {
  await page.waitForTimeout(500);
  return Math.max(...(await peaksOver(page.getByTestId('out-meter'), 600)));
}

test('Resonant Filter Type on Pot 2: zones in plain words, new code that still builds and plays', async ({
  page,
}) => {
  await inputBlockOutput(page, 'filter.svf', 'svf-1');
  // The choice is drawn as a control input on the canvas, like a number setting.
  await expect(port(page, 'svf-1', 'in', 'mode')).toBeVisible();
  const before = await instructionsUsed(page);

  await page.getByTestId('node-svf-1').click();
  const source = page.getByTestId('source-mode');
  // A choice offers a pot or a switch.
  await expect(source.locator('option')).toHaveText(['Fixed value', 'A pot', 'A switch']);
  await source.selectOption('pot');
  await expect(page.getByTestId('binding-mode')).toHaveAttribute('data-kind', 'pot');
  await page.getByTestId('bind-mode-index').selectOption({ label: 'Pot 2' });
  const zones = page.getByTestId('bind-mode-zones');
  await expect(zones).toContainText('Turn Pot 2 to pick:');
  await expect(zones.locator('li')).toHaveText([
    'first quarter: Low-pass',
    'second quarter: Band-pass',
    'third quarter: High-pass',
    'last quarter: Notch',
  ]);
  await page.getByTestId('bind-mode-invert').check();
  await expect(zones.locator('li').first()).toHaveText('first quarter: Notch');
  await page.getByTestId('bind-mode-invert').uncheck();
  // "Controlled by Pot 2", as numbers show it: the ghost chip and the block's settings list.
  await expect(page.getByTestId('node-svf-1').getByTestId('ghost-mode')).toHaveText('Pot 2');
  await expect(page.getByTestId('node-svf-1').locator('.block-params')).toContainText('Pot 2');
  await page.getByTestId('tab-sim').click();
  await expect(page.locator('.knob-wrap').nth(1)).toHaveAttribute(
    'title',
    'Pot 2 controls Resonant Filter: Type',
  );

  // The compile changed (zone picking costs instructions) and the program still builds.
  const after = await instructionsUsed(page);
  console.log(`Resonant Filter patch: ${before} instructions fixed, ${after} with Type on Pot 2`);
  expect(after).toBeGreaterThan(before);
  await page.getByTestId('tab-code').click();
  await expect(page.getByTestId('code')).toContainText('Resonant Filter (svf-1)');
  await expect(page.getByTestId('diagnostics')).toHaveCount(0);

  // It plays, and Pot 2 picks the type: at rest (middle) Band-pass at 1 kHz thins the 440 Hz sine; all the way
  // down is Low-pass, which lets it through.
  await playSine(page);
  const middle = await steadyPeak(page);
  const knob = page.getByTestId('knob-1');
  await knob.focus();
  await knob.press('Home');
  const down = await steadyPeak(page);
  console.log(`Type on Pot 2: middle (Band-pass) ${middle} dBFS, down (Low-pass) ${down} dBFS`);
  expect(middle).toBeGreaterThan(-40);
  expect(down - middle).toBeGreaterThan(6);
});

test('Resonant Filter Type on Switch 1 with chosen options: the switch audibly flips the type', async ({
  page,
}) => {
  await inputBlockOutput(page, 'filter.svf', 'svf-1');
  await page.getByTestId('node-svf-1').click();
  await setNumber(page, 'Cutoff value in Hz', 4000);
  await page.getByTestId('source-mode').selectOption('switch');
  await expect(page.getByTestId('binding-mode')).toHaveAttribute('data-kind', 'switch');
  // Defaults: option 0 when off, option 1 when on; a switch can't reach all four, so it says to use a pot.
  await expect(page.getByTestId('bind-mode-off').locator('option:checked')).toHaveText(
    'Low-pass (keeps the lows)',
  );
  await expect(page.getByTestId('bind-mode-on').locator('option:checked')).toHaveText(
    'Band-pass (keeps a slice)',
  );
  await expect(page.getByTestId('bind-mode-switch-note')).toContainText('A switch has two positions');
  await page.getByTestId('bind-mode-off').selectOption({ label: 'High-pass (keeps the highs)' });
  await page.getByTestId('bind-mode-on').selectOption({ label: 'Low-pass (keeps the lows)' });
  await expect(page.getByTestId('node-svf-1').getByTestId('ghost-mode')).toHaveText('Switch 1');
  const b = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fxstudio: {
            store: { getState(): { graph: { nodes: { id: string; params: Record<string, unknown> }[] } } };
          };
        }
      ).__fxstudio.store
        .getState()
        .graph.nodes.find((n) => n.id === 'svf-1')!.params.mode,
  );
  expect(b).toEqual({ kind: 'switch', index: 0, off: 2, on: 0 });

  // A 440 Hz sine with the cutoff at 4 kHz: high-pass (off) removes most of it, low-pass (on) keeps it.
  await playSine(page);
  const off = await steadyPeak(page);
  await page.getByTestId('switch-0').click();
  const on = await steadyPeak(page);
  console.log(`Type on Switch 1: off (High-pass) ${off} dBFS, on (Low-pass) ${on} dBFS`);
  expect(on - off).toBeGreaterThan(20);
});

test('Shelf Boost/Cut on a pot keeps its range above 0 dB', async ({ page }) => {
  await inputBlockOutput(page, 'filter.shelf', 'shelf-1');
  await page.getByTestId('node-shelf-1').click();
  await page.getByTestId('source-gain').selectOption('pot');
  await expect(page.getByLabel('Pot down in dB')).toHaveValue('-15');
  await expect(page.getByLabel('Pot up in dB')).toHaveValue('12');
  // No "can only turn the sound down" note for a boost.
  await expect(page.getByTestId('binding-gain')).not.toContainText('only turn the sound down');
  await setNumber(page, 'Pot up in dB', 9);
  await expect(page.getByLabel('Pot up in dB')).toHaveValue('9');
  await setNumber(page, 'Pot up in dB', 30);
  await expect(page.getByLabel('Pot up in dB')).toHaveValue('12');
  await page.getByTestId('tab-code').click();
  await expect(page.getByTestId('code')).toContainText('Shelf EQ (shelf-1)');
  await expect(page.getByTestId('diagnostics')).toHaveCount(0);

  // Pot 1 up vs down on the 440 Hz sine (inside the low shelf): louder at the top than with the shelf flat.
  await playSine(page);
  const knob = page.getByTestId('knob-0');
  await knob.focus();
  await knob.press('End');
  const up = await steadyPeak(page);
  await knob.press('Home');
  const down = await steadyPeak(page);
  console.log(`Shelf Boost/Cut on Pot 1: up ${up} dBFS, down ${down} dBFS`);
  expect(up - down).toBeGreaterThan(6);
});

test('a Pot block wired into Type, then unwired, gives the last fixed choice back', async ({ page }) => {
  await inputBlockOutput(page, 'filter.svf', 'svf-1');
  await page.getByTestId('node-svf-1').click();
  await page.locator('#param-mode').selectOption('bandpass');
  await dropBlock(page, 'control.pot', 120, 420);
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'svf-1', 'in', 'mode'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await page.getByTestId('node-svf-1').click();
  await expect(page.getByTestId('bound-mode')).toContainText('Controlled by Pot');
  await expect(page.getByTestId('diagnostics')).toHaveCount(0);
  await page.getByTestId('bound-mode').getByRole('button', { name: 'Unwire' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await expect(page.locator('#param-mode')).toHaveValue('bandpass');
});

test('choice binding menu screenshot', async ({ page }) => {
  test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
  await inputBlockOutput(page, 'filter.svf', 'svf-1');
  await page.getByTestId('node-svf-1').click();
  await page.getByTestId('source-mode').selectOption('pot');
  await page.getByTestId('bind-mode-index').selectOption({ label: 'Pot 2' });
  await page.getByTestId('param-mode').hover();
  await page.screenshot({ path: 'docs/screenshot-bind-choice.png' });
});
