/**
 * M3 editor features, driven through the real UI and measured on the real emulator in the AudioWorklet:
 * universal bindings, slider snap/reset, the virtual pedal's LEDs, snapshots and level-matched A/B.
 */
import { expect, test, type Page } from '@playwright/test';
import { buildInputGainOutput, dropBlock, openApp, peaksOver, pickSource, setNumber } from './helpers.ts';

/** Max peak (dBFS) over 600 ms of a steady sine, after letting a change settle. */
async function steadyPeak(page: Page): Promise<number> {
  await page.waitForTimeout(500);
  return Math.max(...(await peaksOver(page.getByTestId('out-meter'), 600)));
}

/** Peak of what actually reaches the speakers (after the A/B trim), read in the page (dev hook). */
async function speakerPeak(page: Page): Promise<number> {
  await page.waitForTimeout(300);
  return page.evaluate(() =>
    (window as unknown as { __fxstudio: { speakerPeakDb(): number } }).__fxstudio.speakerPeakDb(),
  );
}

async function playSine(page: Page) {
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'test:sine');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-loaded', /.+/);
}

const amountValue = (page: Page) => page.getByLabel('Amount value in dB');

test('Gain bound to Pot 2 in the inspector follows the virtual pot (40 dB range), shown as a ghost chip', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('source-amount').selectOption('pot');
  const editor = page.getByTestId('binding-amount');
  await expect(editor).toHaveAttribute('data-kind', 'pot');
  // First free pot is Pot 1 (users never see a 0).
  await expect(page.getByTestId('bind-amount-index').locator('option:checked')).toHaveText('Pot 1');
  await page.getByTestId('bind-amount-index').selectOption({ label: 'Pot 2' });
  await setNumber(page, 'Pot down in dB', -40);
  await setNumber(page, 'Pot up in dB', 0);
  await page.getByTestId('bind-amount-curve').selectOption('linear');
  await expect(page.getByTestId('node-gain-1').getByTestId('ghost-amount')).toHaveText('Pot 2');
  await expect(page.getByTestId('node-gain-1').locator('.block-params')).toContainText('Pot 2');
  // The stored binding is the contract's sugar, 0-based.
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
        .graph.nodes.find((n) => n.id === 'gain-1')!.params.amount,
  );
  expect(b).toEqual({
    kind: 'pot',
    index: 1,
    min: -40,
    max: 0,
    curve: 'linear',
    smoothingMs: 10,
    invert: false,
  });
  // The pedal panel says what Pot 2 does.
  await page.getByTestId('tab-sim').click();
  await expect(page.locator('.knob-wrap').nth(1)).toHaveAttribute('title', 'Pot 2 controls Gain: Amount');

  await playSine(page);
  const knob = page.getByTestId('knob-1');
  await knob.focus();
  await knob.press('End');
  const up = await steadyPeak(page);
  await knob.press('Home');
  const down = await steadyPeak(page);
  // Pot 1 is not bound: turning it changes nothing.
  await page.getByTestId('knob-0').focus();
  await page.getByTestId('knob-0').press('End');
  const other = await steadyPeak(page);
  console.log(`Pot 2 up: ${up} dBFS, down: ${down} dBFS, Pot 1 moved: ${other} dBFS`);
  expect(up).toBeGreaterThan(-12.6);
  expect(up).toBeLessThan(-11.4);
  expect(up - down).toBeGreaterThan(39);
  expect(up - down).toBeLessThan(41);
  expect(Math.abs(other - down)).toBeLessThan(0.5);

  // Back to a fixed value: the slider returns and the ghost chip goes.
  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('source-amount').selectOption('const');
  await expect(page.getByRole('slider', { name: 'Amount', exact: true })).toBeVisible();
  await expect(page.getByTestId('node-gain-1').getByTestId('ghost-amount')).toHaveCount(0);
});

test('LFO, switch and tap bindings: each picks its own editor, and the switch audibly jumps', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('source-amount').selectOption('lfo');
  await expect(page.getByTestId('binding-amount')).toHaveAttribute('data-kind', 'lfo');
  await expect(page.getByTestId('node-gain-1').getByTestId('ghost-amount')).toHaveText('LFO 2 Hz');
  await page.getByTestId('source-amount').selectOption('tap');
  await expect(page.getByTestId('node-gain-1').getByTestId('ghost-amount')).toHaveText('Tap tempo');
  await page.getByTestId('source-amount').selectOption('switch');
  await expect(page.getByTestId('node-gain-1').getByTestId('ghost-amount')).toHaveText('Switch 1');
  await setNumber(page, 'When off in dB', -30);
  await setNumber(page, 'When on in dB', 0);
  await playSine(page);
  const off = await steadyPeak(page);
  await page.getByTestId('switch-0').click();
  const on = await steadyPeak(page);
  console.log(`Switch 1 off: ${off} dBFS, on: ${on} dBFS`);
  expect(on - off).toBeGreaterThan(29);
  expect(on - off).toBeLessThan(31);
});

test('tap tempo says what it does (ADR-023): a time follows the tap gap, a speed makes one cycle per tap', async ({
  page,
}) => {
  await openApp(page);
  await dropBlock(page, 'time.delay', 150, 120);
  await page.getByTestId('source-time').selectOption('tap');
  await expect(page.getByTestId('bind-time-tap-note')).toHaveText(
    'Follows the time between your taps, up to the longest time.',
  );
  await dropBlock(page, 'mod.tremolo', 450, 120);
  await page.getByTestId('source-rate').selectOption('tap');
  await expect(page.getByTestId('bind-rate-tap-note')).toHaveText(
    'One cycle per tap: tap faster and it speeds up. It stays between Lowest and Highest.',
  );
  // A level on tap tempo gets no note.
  await page.getByTestId('source-depth').selectOption('tap');
  await expect(page.getByTestId('bind-depth-tap-note')).toHaveCount(0);
});

test('sliders: double-click resets to the default, and a drag near it sticks there', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -20);
  await expect(amountValue(page)).toHaveValue('-20');
  const slider = page.getByRole('slider', { name: 'Amount', exact: true });
  await slider.dblclick();
  await expect(amountValue(page)).toHaveValue('0');
  // Drag from -20 dB to 3 px to the right of where 0 dB sits: it lands on exactly 0.
  await setNumber(page, 'Amount value in dB', -20);
  const box = (await slider.boundingBox())!;
  const at = (v: number) => box.x + 8 + ((v + 60) / 72) * (box.width - 16);
  const y = box.y + box.height / 2;
  await page.mouse.move(at(-20), y);
  await page.mouse.down();
  await page.mouse.move(at(0) + 3, y, { steps: 8 });
  await page.mouse.up();
  await expect(amountValue(page)).toHaveValue('0');
  await expect(page.getByTestId('default-mark-amount')).toHaveClass(/is-at/);
});

test('LEDs: off and explained when nothing lights them; lit by a program that sets USER0', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('leds')).toHaveAttribute('data-used', 'no');
  await expect(page.locator('.pedal-note')).toHaveText(/nothing in this patch turns them on/);
  await playSine(page);
  await page.waitForTimeout(300);
  await expect(page.getByTestId('led-0')).toHaveAttribute('aria-label', 'Light 1 off');
  // Dev hook: a hand-written program that sets user output 0 from bit 4 of r0 (preset 0x10), IS v1.2 p.38.
  await page.evaluate(() =>
    (
      window as unknown as { __fxstudio: { overrideProgram(s: string | null): void } }
    ).__fxstudio.overrideProgram('.creg r0 0x10\nset user0|4, r0\n'),
  );
  await expect(page.getByTestId('led-0')).toHaveAttribute('aria-label', 'Light 1 on');
  await expect(page.getByTestId('led-1')).toHaveAttribute('aria-label', 'Light 2 off');
  await expect(page.getByTestId('leds')).toHaveAttribute('data-used', 'yes');
  await page.evaluate(() =>
    (
      window as unknown as { __fxstudio: { overrideProgram(s: string | null): void } }
    ).__fxstudio.overrideProgram(null),
  );
});

test('snapshots: save, recall (undoable); A/B is level-matched on the emulator, with clip lights', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -20);
  await page.getByTestId('tab-snapshots').click();
  await page.getByTestId('snap-save').click();
  await expect(page.getByTestId('snap-list').locator('li')).toHaveCount(1);
  await expect(page.getByLabel('Name of Snapshot 1')).toHaveValue('Snapshot 1');

  await setNumber(page, 'Amount value in dB', 0);
  await page.getByTestId('snap-recall-snap-1').click();
  await expect(amountValue(page)).toHaveValue('-20');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(amountValue(page)).toHaveValue('0');

  // A = the canvas (0 dB), B = Snapshot 1 (-20 dB).
  await page.getByTestId('ab-choice-b').selectOption({ label: 'Snapshot 1' });
  await page.getByTestId('ab-on').check();
  await pickSourceFromSnapshots(page);
  const match = page.getByTestId('ab-match');
  await expect(match).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  const loudA = Number(await match.getAttribute('data-loud-a'));
  const loudB = Number(await match.getAttribute('data-loud-b'));
  const trimA = Number(await match.getAttribute('data-trim-a'));
  console.log(`A/B measured: A ${loudA} dB, B ${loudB} dB, A trimmed ${trimA} dB`);
  expect(loudA - loudB).toBeGreaterThan(19.5);
  expect(loudA - loudB).toBeLessThan(20.5);
  expect(trimA).toBeCloseTo(-(loudA - loudB), 0);
  expect(Number(await match.getAttribute('data-trim-b'))).toBe(0);
  await expect(page.getByTestId('ab-a')).toContainText(`${trimA.toFixed(1)} dB`);

  await page.getByTestId('play').click();
  await page.getByTestId('ab-a').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-trim-db', trimA.toFixed(1));
  const peakA = await steadyPeak(page);
  const speakerA = await speakerPeak(page);
  await page.getByTestId('ab-b').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-trim-db', '0.0');
  const peakB = await steadyPeak(page);
  const speakerB = await speakerPeak(page);
  console.log(`A/B at the speakers (after the trim): A ${speakerA} dBFS, B ${speakerB} dBFS`);
  // What you hear is level-matched: within 1 dB, and A is really turned down by its trim.
  expect(Math.abs(speakerA - speakerB)).toBeLessThan(1);
  expect(Math.abs(speakerA - (peakA + trimA))).toBeLessThan(1);
  console.log(`A/B chip output (before the trim): A ${peakA} dBFS, B ${peakB} dBFS`);
  // The meters read the chip's own output (before the trim): A really is 20 dB louder.
  expect(peakA - peakB).toBeGreaterThan(19.5);
  expect(peakA - peakB).toBeLessThan(20.5);
  // The canvas itself was never changed by listening to B.
  await expect(amountValue(page)).toHaveValue('0');

  // Clip lights: turn A up to +12 dB, the steady -12 dBFS sine hits 0 dBFS and clips; B stays clean.
  await expect(page.getByTestId('ab-clip-a')).toHaveAttribute('data-clipped', 'no');
  await setNumber(page, 'Amount value in dB', 12);
  await page.getByTestId('ab-a').click();
  await expect(page.getByTestId('ab-clip-a')).toHaveAttribute('data-clipped', 'yes', { timeout: 5000 });
  await expect(page.getByTestId('ab-clip-b')).toHaveAttribute('data-clipped', 'no');
  await expect(page.getByTestId('ab-clip-a')).toHaveAttribute('data-predicted', 'yes', { timeout: 15_000 });
});

/** The steady sine is picked in the Simulator tab; come back to Snapshots & A/B afterwards. */
async function pickSourceFromSnapshots(page: Page) {
  await page.getByTestId('tab-sim').click();
  await pickSource(page, 'test:sine');
  await page.getByTestId('tab-snapshots').click();
}

test('snapshots are saved in the project file and come back on open', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -9);
  await page.getByTestId('tab-snapshots').click();
  await page.getByTestId('snap-save').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('save').click();
  const path = await (await download).path();
  const text = (await import('node:fs')).readFileSync(path, 'utf8');
  const file = JSON.parse(text) as {
    snapshots: { name: string; params: Record<string, Record<string, unknown>> }[];
  };
  expect(file.snapshots).toHaveLength(1);
  expect(file.snapshots[0]!.params['gain-1']!.amount).toEqual({ kind: 'const', value: -9 });
  await page.reload();
  await page
    .getByTestId('open-file')
    .setInputFiles({ name: 'p.fxstudio', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.getByTestId('tab-snapshots').click();
  await expect(page.getByLabel('Name of Snapshot 1')).toHaveValue('Snapshot 1');
});

test('"Fixed value" gives back the value from this patch only, never one from a patch opened before', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -30);
  await page.getByTestId('source-amount').selectOption('pot');
  // In the same patch, Fixed value brings -30 back.
  await page.getByTestId('source-amount').selectOption('const');
  await expect(page.getByLabel('Amount value in dB')).toHaveValue('-30');
  await page.getByTestId('source-amount').selectOption('pot');
  const download = page.waitForEvent('download');
  await page.getByTestId('save').click();
  const text = (await import('node:fs')).readFileSync((await (await download).path())!, 'utf8');
  // Open a patch (here the same file) whose gain-1 is already on a pot: it has no earlier fixed value.
  await page
    .getByTestId('open-file')
    .setInputFiles({ name: 'p.fxstudio', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.getByTestId('node-gain-1').click();
  await expect(page.getByTestId('binding-amount')).toBeVisible();
  await page.getByTestId('source-amount').selectOption('const');
  await expect(page.getByLabel('Amount value in dB')).toHaveValue('0');
});

test('glossary: words in errors and block docs open a plain-language popover', async ({ page }) => {
  await openApp(page);
  for (let k = 0; k < 5; k++) await dropBlock(page, 'mod.tremolo', 120 + 150 * k, 120 + 60 * k);
  await page.getByTestId('tab-code').click();
  const diag = page.getByTestId('diagnostics').locator('[data-code="RES_SINE_LFOS_FULL"]');
  await expect(diag).toBeVisible();
  // "wobble generators (LFOs)": the first glossary word links, once.
  const term = diag.getByTestId('term-lfo');
  await expect(term).toHaveText('wobble generators');
  await term.hover();
  await expect(diag.getByTestId('term-pop')).toContainText('Low-frequency oscillator');
  await expect(diag.getByTestId('term-pop')).toContainText('Lesson: ');
  // Keyboard: focus opens, Escape closes.
  await page.mouse.move(0, 0);
  await term.focus();
  await expect(diag.getByTestId('term-pop')).toBeVisible();
  await term.press('Escape');
  await expect(diag.getByTestId('term-pop')).toHaveCount(0);

  // Block docs: the Delay's one-liner explains "echo".
  await dropBlock(page, 'time.delay', 300, 500);
  await page.getByTestId('node-delay-1').click();
  const one = page.getByTestId('one-liner');
  await one.getByTestId('term-delay').click();
  await expect(one.getByTestId('term-pop')).toContainText('far wall');
});

test('glossary in a lesson: the tremolo lesson explains LFO in place', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId('lesson-u2-l1-tremolo').click();
  const card = page.getByTestId('lesson-card');
  // Skip to the step that introduces the LFO (this test is only about the text).
  const body = page.locator('.lesson-body');
  for (const step of ['play', 'faster', 'deeper', 'none']) {
    await expect(body).toHaveAttribute('data-step', step);
    await page.getByTestId('lesson-skip').click();
  }
  await expect(body).toHaveAttribute('data-step', 'lfo');
  const term = card.getByTestId('term-lfo');
  await term.hover();
  await expect(card.getByTestId('term-pop')).toContainText('wobble');
});
