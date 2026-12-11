/**
 * Quality gate 8: complete lesson u1-l1 by following only its own steps, like a first-time user.
 * Every UI action here is one the step text asks for.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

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

async function stepIs(page: Page, id: string) {
  await expect(page.locator('.lesson-body')).toHaveAttribute('data-step', id);
}

async function startAsBeginner(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /No, I.m new/ }).click();
  await expect(page.getByTestId('lesson-card')).toContainText('Sound goes in, sound comes out');
}

test('complete u1-l1 by following its steps', async ({ page }) => {
  await startAsBeginner(page);
  const next = page.getByTestId('lesson-next');
  const ring = page.getByTestId('tour-ring');

  // welcome: press Play.
  await stepIs(page, 'welcome');
  await expect(page.getByTestId('lesson-step')).toHaveText('Step 1 of 6');
  await expect(ring).toHaveAttribute('data-target', 'transport.play');
  await expect(next).toBeDisabled();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('lesson-goal')).toContainText('Nice');
  await next.click();

  // meet-input / meet-output: read, then Next. The highlight sits on the named block.
  await stepIs(page, 'meet-input');
  await expect(ring).toHaveAttribute('data-target', 'node:in');
  await expect(ring).toBeVisible();
  await next.click();
  await stepIs(page, 'meet-output');
  await expect(ring).toHaveAttribute('data-target', 'node:out');
  await next.click();

  // cut-wire: click the wire and press Delete.
  await stepIs(page, 'cut-wire');
  await expect(ring).toHaveAttribute('data-target', 'edge:in-out');
  await expect(ring).toBeVisible();
  await expect(next).toBeDisabled();
  const edge = page.locator('.react-flow__edge[data-id="in-out"]');
  const box = (await edge.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(edge).toHaveClass(/selected/);
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await next.click();

  // reconnect: drag from Input's right-hand dot to Output's left-hand dot.
  await stepIs(page, 'reconnect');
  await expect(next).toBeDisabled();
  await wire(page, port(page, 'in', 'out', 'l'), port(page, 'out', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await next.click();

  // done.
  await stepIs(page, 'done');
  await expect(next).toHaveText('Finish');
  await next.click();
  await expect(page.getByTestId('lesson-finished')).toBeVisible();
  const progress = await page.evaluate(() => localStorage.getItem('fxstudio.lessonProgress'));
  expect(JSON.parse(progress!)['u1-l1-signal-path']).toEqual({ step: 5, done: true });
  await expect(page.getByTestId('lesson-problems')).toHaveCount(0);
});

test('hint ladder, show me, reset to step and skip on u1-l1', async ({ page }) => {
  await startAsBeginner(page);
  // Skip straight to the cut-wire step.
  for (let i = 0; i < 3; i++) await page.getByTestId('lesson-skip').click();
  await stepIs(page, 'cut-wire');

  const hints = page.getByTestId('lesson-hints');
  await page.getByTestId('lesson-hint').click();
  await expect(hints).toContainText('Click the thin line between the two blocks');
  await expect(page.getByTestId('lesson-showme')).toHaveCount(0);
  await page.getByTestId('lesson-hint').click(); // stronger hint
  await expect(hints).toContainText('press Delete or Backspace');
  await expect(page.getByTestId('lesson-hint')).toHaveCount(0);

  // "Show me" applies the step's solution patch: the wire is gone and the goal is met.
  await page.getByTestId('lesson-showme').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(page.getByTestId('lesson-goal')).toContainText('Nice');

  // Reset to step brings the wire back and un-meets the goal.
  await page.getByTestId('lesson-reset').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.getByTestId('lesson-next')).toBeDisabled();

  // Skip moves on even though the goal isn't met; "show me" on reconnect restores the wire.
  await page.getByTestId('lesson-skip').click();
  await stepIs(page, 'reconnect');
  // The wire is still there (Reset step brought it back), so this step's goal is already met: the card is
  // compact, with no hints to offer.
  await expect(page.getByTestId('lesson-goal')).toHaveText('✓ Nice! Press Next.');
  await expect(page.getByTestId('lesson-hint')).toHaveCount(0);
  // Cut it again; the hints come back.
  const edge = page.locator('.react-flow__edge[data-id="in-out"]');
  const box = (await edge.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(page.getByTestId('lesson-next')).toBeDisabled();
  await page.getByTestId('lesson-hint').click();
  await page.getByTestId('lesson-hint').click();
  await page.getByTestId('lesson-showme').click();
  await expect(page.getByTestId('lesson-next')).toBeEnabled();
});
