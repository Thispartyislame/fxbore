/**
 * The real pipeline in the editor: lower -> compile -> assemble -> emulator in the AudioWorklet.
 * Nothing here is mocked; the numbers checked are the ones the app computed.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

async function dropBlock(page: Page, type: string, x: number, y: number) {
  await page
    .getByTestId(`palette-${type}`)
    .dragTo(page.locator('.canvas-wrap'), { targetPosition: { x, y } });
}

async function wire(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

const port = (page: Page, node: string, dir: 'in' | 'out', id: string) =>
  page.getByTestId(`node-${node}`).getByTestId(`port-${dir}-${id}`);

async function buildInputGainOutput(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.gain', 420, 120);
  await dropBlock(page, 'io.output', 720, 120);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'gain-1', 'in', 'in'));
  await wire(page, port(page, 'gain-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
}

async function setGainDb(page: Page, db: number) {
  await page.getByTestId('node-gain-1').click();
  const field = page.getByLabel('Amount value in dB');
  await field.fill(String(db));
  await field.press('Enter');
}

/** Peak output level the audio engine last reported, in dBFS. */
async function peakDb(page: Page): Promise<number> {
  const v = await page.getByTestId('out-meter').getAttribute('data-peak-db');
  return v === '-inf' || v === null ? -Infinity : Number(v);
}

test('Input -> Gain -> Output shows real code, real meters and "unknown" time', async ({ page }) => {
  await buildInputGainOutput(page);

  await page.getByTestId('tab-code').click();
  const code = page.getByTestId('code');
  await expect(code).toContainText(/cpy_cs\s+r\d+,\s*in0/);
  await expect(code).toContainText(/cpy_sc\s+out0,\s*acc32/);
  await expect(code).not.toContainText(/placeholder/i);
  await expect(page.getByTestId('diagnostics')).toHaveCount(0);

  // Selecting Gain highlights the code it generated (and only that).
  await page.getByTestId('node-gain-1').click();
  const hl = code.locator('.code-line.is-hl');
  await expect(hl.filter({ hasText: '---- Gain (gain-1) ----' })).toHaveCount(1);
  await expect(hl.filter({ hasText: /cpy_cs/ })).toHaveCount(0);

  // Time per sample: unknown (no published clock costs), with the reason on hover.
  const chip = page.getByTestId('budget-chip');
  await expect(chip).toHaveText('Time per sample unknown');
  await expect(chip).toHaveAttribute('title', /haven't published how long each instruction takes/);
  await page.getByTestId('tab-resources').click();
  await expect(page.getByTestId('meter-insclks-value')).toHaveText('unknown');
  await expect(page.getByTestId('meter-insclks')).toHaveAttribute(
    'title',
    /The chip's makers haven't published how long each instruction takes yet, so we can't measure this\./,
  );
  // Program space is the compiler's real count, and the code pane has exactly that many instructions.
  const prog = await page.getByTestId('meter-instructions-value').textContent();
  const used = Number(prog!.split('/')[0]!.trim());
  expect(used).toBeGreaterThan(0);
  await page.getByTestId('tab-code').click();
  const lines = await code.locator('code').allTextContents();
  const instr = lines.filter((t) => /^\s*[a-z][a-z0-9_]*\s+[^:]/i.test(t) && !/^\s*[.;]/.test(t));
  expect(instr.length).toBe(used);
});

test('five tremolos run out of LFOs: beginner message, technical detail one click deeper', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
  for (let k = 0; k < 5; k++) await dropBlock(page, 'mod.tremolo', 120 + 150 * k, 120 + 60 * k);
  await expect(page.locator('.react-flow__node')).toHaveCount(5);

  await page.getByTestId('tab-code').click();
  const diag = page.getByTestId('diagnostics').locator('[data-code="RES_SINE_LFOS_FULL"]');
  await expect(diag).toContainText("You've run out of wobble generators (LFOs): the chip has 4");
  const detail = diag.locator('details');
  await expect(detail.locator('code')).toBeHidden();
  await detail.locator('summary').click();
  await expect(detail.locator('code')).toContainText('DS_V1 p.13');

  await page.getByTestId('tab-resources').click();
  await expect(page.getByTestId('resource-problems')).toContainText('run out of wobble generators');
  await expect(page.getByTestId('meter-sineLfos-value')).toContainText('4 / 4');
});

test('the simulator plays the real program, follows edits, and goes silent when it cannot run', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('source').selectOption('test:sine'); // the -12 dBFS test tone
  const status = page.getByTestId('sim-status');
  await expect(status).toHaveText(
    'Press ▶ Play my pedal (at the top of the window) to hear your patch run on a simulated FXCore chip.',
  );
  await expect(page.getByTestId('play-problem')).toHaveCount(0);

  await page.getByTestId('play').click();
  await expect(status).toHaveAttribute('data-sim', 'ok');
  await expect(status).toHaveAttribute('data-loaded', /^[0-9a-f]{64}$/);
  await expect(status).toHaveText('Playing: your patch is running on a simulated FXCore chip.');

  // Test sine at -12 dBFS through 0 dB gain: the emulator's output peaks near -12 dBFS.
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeGreaterThan(-12.5);
  expect(await peakDb(page)).toBeLessThan(-11.5);
  const first = await status.getAttribute('data-loaded');

  // Turn the gain down 12 dB while playing: a new program is loaded and the output drops by 12 dB.
  await setGainDb(page, -12);
  await page.getByTestId('tab-sim').click();
  await expect(status).not.toHaveAttribute('data-loaded', first!);
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeLessThan(-23.5);
  expect(await peakDb(page)).toBeGreaterThan(-24.5);

  // Five tremolos can't be compiled: the simulator says so and plays silence, not the dry sound.
  for (let k = 0; k < 5; k++) await dropBlock(page, 'mod.tremolo', 150 + 140 * k, 380);
  await page.getByTestId('tab-sim').click();
  await expect(status).toHaveAttribute('data-sim', 'no-program');
  await expect(status).toContainText("The simulator is silent because this patch can't be turned into");
  // Next to Play my pedal (on any tab), "Why no sound?" opens the Simulator tab, where the reason is.
  await page.getByTestId('tab-code').click();
  await page.getByTestId('play-problem').click();
  await expect(page.getByTestId('tab-sim')).toHaveAttribute('aria-selected', 'true');
  // The engine's meter floor is -120 dBFS (METER_FLOOR_DB): it reports exact digital silence as -120.
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeLessThanOrEqual(-120);

  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');
});

test('turning a virtual pot changes what the emulator plays', async ({ page }) => {
  await buildInputGainOutput(page);
  await dropBlock(page, 'control.pot', 120, 340);
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'gain-1', 'in', 'amount'));
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('source').selectOption('test:sine'); // the -12 dBFS test tone
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');

  const knob = page.getByTestId('knob-0');
  await knob.focus();
  await knob.press('End');
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeGreaterThan(-13);
  const loud = await peakDb(page);
  await knob.press('Home');
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeLessThan(loud - 20);
  console.log(`Pot 1 at max: ${loud} dBFS; at min: ${await peakDb(page)} dBFS`);
});
