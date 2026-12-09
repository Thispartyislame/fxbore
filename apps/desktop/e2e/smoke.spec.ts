import { expect, test, type Locator, type Page } from '@playwright/test';

/** Drag a palette item onto the canvas at a point relative to the canvas' top-left corner. */
async function dropBlock(page: Page, type: string, x: number, y: number) {
  await page
    .getByTestId(`palette-${type}`)
    .dragTo(page.locator('.canvas-wrap'), { targetPosition: { x, y } });
}

/** Drag a wire from one handle to another with the mouse, like a user would. */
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

test('build Input -> Gain -> Output and see the code update', async ({ page }) => {
  await page.goto('/');

  // First launch asks about experience; the answer is remembered.
  await expect(page.getByRole('heading', { name: 'Welcome to FXCore Studio' })).toBeVisible();
  await page.getByRole('button', { name: /Yes, I have/ }).click();
  await expect(page.getByTestId('welcome')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('fxstudio.learnMode'))).toBe('experienced');

  // Experienced users get the quick tour, run by the lesson engine. Walk it to the end.
  const card = page.getByTestId('lesson-card');
  await expect(card).toContainText('Quick tour');
  await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', 'palette');
  for (const target of [
    'canvas',
    'inspector',
    'tab-code',
    'tab-resources',
    'transport.play',
    'lessons-menu',
  ]) {
    await page.getByTestId('lesson-next').click();
    await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', target);
  }
  await page.getByTestId('lesson-next').click();
  await expect(page.getByTestId('lesson-finished')).toBeVisible();
  await page.getByTestId('lesson-close').click();
  await expect(card).toBeHidden();

  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.gain', 420, 120);
  await dropBlock(page, 'io.output', 720, 120);
  await dropBlock(page, 'control.pot', 120, 320);
  for (const id of ['input-1', 'gain-1', 'output-1', 'pot-1'])
    await expect(page.getByTestId(`node-${id}`)).toBeVisible();

  // A mismatched wire (knob -> audio input) is refused with a plain-language reason.
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'gain-1', 'in', 'in'));
  await expect(page.getByTestId('notice')).toContainText("A control signal can't plug into a sound input");
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);

  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'gain-1', 'in', 'in'));
  await wire(page, port(page, 'gain-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  // Code pane: selecting Gain highlights its lines; the output now reads from the gain.
  await page.getByTestId('tab-code').click();
  const code = page.getByTestId('code');
  await expect(
    code.locator('.code-line[data-node="output-1"]').filter({ hasText: /cpy_sc\s+out0, acc32/ }),
  ).toHaveCount(1);
  await page.getByTestId('node-gain-1').click();
  await expect(code.locator('.code-line.is-hl').filter({ hasText: '---- Gain (gain-1) ----' })).toHaveCount(
    1,
  );
  await expect(page.getByTestId('one-liner')).toHaveText('Turns the sound up or down, like a volume knob.');

  // Clicking a line selects the block that made it.
  await code.locator('.code-line[data-node="output-1"]').first().click();
  await expect(page.getByTestId('node-output-1')).toHaveClass(/is-selected/);

  // Undo removes the last wire.
  await page.locator('body').press('Control+z');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});

test('ADR-011: wire a Pot into Gain Amount, then unwire to get the slider back', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
  await dropBlock(page, 'control.pot', 120, 300);
  await dropBlock(page, 'util.gain', 460, 120);

  // Set Amount to -12 dB with the inspector's number field.
  await page.getByTestId('node-gain-1').click();
  const field = page.getByLabel('Amount value in dB');
  await field.fill('-12');
  await field.press('Enter');
  await expect(page.getByTestId('node-gain-1')).toContainText('-12.0 dB');

  // Amount is drawn as a control port; wiring the Pot into it hands the setting over.
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'gain-1', 'in', 'amount'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByTestId('node-gain-1').click();
  await expect(page.getByTestId('bound-amount')).toContainText('Controlled by Pot');
  await expect(page.getByLabel('Amount value in dB')).toHaveCount(0);

  // Unwire on the canvas: select the wire and press Delete. The slider returns with the old value.
  const edge = page.locator('.react-flow__edge').first();
  const box = (await edge.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.getByTestId('node-gain-1').click();
  await expect(page.getByLabel('Amount value in dB')).toHaveValue('-12');
  await expect(page.getByTestId('bound-amount')).toHaveCount(0);
});

test('save a project and open it again', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'io.output', 520, 120);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'output-1', 'in', 'l'));

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  expect(download.suggestedFilename()).toBe('Untitled-pedal.fxstudio');
  const chunks: Buffer[] = [];
  for await (const c of await download.createReadStream()) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  expect(JSON.parse(text)).toMatchObject({ format: 'fxstudio', schemaVersion: 1 });

  // Delete everything, then open the saved file.
  await page.locator('.react-flow__pane').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
  const file = (name: string, body: string) => ({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(body),
  });
  await page.getByTestId('open-file').setInputFiles(file('p.fxstudio', text));
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // A broken file is refused in plain words.
  await page.getByTestId('open-file').setInputFiles(file('bad.fxstudio', '{oops'));
  await expect(page.getByTestId('notice')).toContainText("isn't a FXCore Studio project");
});
