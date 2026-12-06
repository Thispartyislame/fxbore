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

  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'io.gain', 420, 120);
  await dropBlock(page, 'io.output', 720, 120);
  await dropBlock(page, 'control.pot', 120, 320);
  for (const id of ['input-1', 'gain-1', 'output-1', 'pot-1'])
    await expect(page.getByTestId(`node-${id}`)).toBeVisible();

  // A mismatched wire (knob -> audio input) is refused with a plain-language reason.
  await wire(page, port(page, 'pot-1', 'out', 'out'), port(page, 'gain-1', 'in', 'in'));
  await expect(page.getByTestId('notice')).toContainText('Match the colours');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);

  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'gain-1', 'in', 'in'));
  await wire(page, port(page, 'gain-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  // Code pane: selecting Gain highlights its lines; the output now reads from the gain.
  await page.getByTestId('tab-code').click();
  const code = page.getByTestId('code');
  await expect(code).toContainText('fake.write  out_l, gain-1.out');
  await page.getByTestId('node-gain-1').click();
  await expect(code.locator('.code-line.is-hl').first()).toContainText('Gain (gain-1)');
  await expect(page.getByTestId('one-liner')).toHaveText('Turns the volume up or down.');

  // Clicking a line selects the block that made it.
  await code.locator('.code-line[data-node="output-1"]').first().click();
  await expect(page.getByTestId('node-output-1')).toHaveClass(/is-selected/);

  // Undo removes the last wire.
  await page.locator('body').press('Control+z');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});
