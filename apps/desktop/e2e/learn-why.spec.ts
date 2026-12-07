/** Plain-language problems link to the lesson that explains them (Diagnostic.lessonRef). */
import { expect, test } from '@playwright/test';
import { dropBlock, openApp, port, wire } from './helpers.ts';

test('a compile problem\'s "Learn why" opens its lesson, after asking before replacing the canvas', async ({
  page,
}) => {
  await openApp(page);
  await dropBlock(page, 'io.input', 200, 150);
  await page.getByTestId('tab-code').click();
  const diag = page.getByTestId('diagnostics').locator('[data-code="GRAPH_NO_OUTPUT"]');
  await expect(diag).toContainText("There's no Output block yet");
  const link = diag.getByTestId('learn-why');
  await expect(link).toHaveAttribute('data-lesson', 'u1-l1-signal-path');

  // The lesson has its own start patch: the app asks first. "Not now" keeps the canvas.
  await link.click();
  await expect(diag.getByTestId('learn-why-confirm')).toContainText('replaces what is on your canvas');
  await diag.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByTestId('lesson-card')).toHaveCount(0);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  await diag.getByTestId('learn-why').click();
  await diag.getByTestId('learn-why-open').click();
  await expect(page.getByTestId('lesson-card')).toBeVisible();
  await expect(page.getByTestId('lesson-card').locator('.lesson-title')).toHaveText(
    'Sound goes in, sound comes out',
  );
});

test('a refused wire explains why in a message with a "Learn why" link', async ({ page }) => {
  await openApp(page);
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.gain', 420, 120);
  // Sound into a control input (e.g. a pot's): refused.
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'gain-1', 'in', 'amount'));
  const toast = page.getByTestId('notice');
  await expect(toast).toContainText("can't plug into");
  await expect(toast.getByTestId('learn-why')).toHaveAttribute('data-lesson', 'u1-l1-signal-path');
  await toast.getByTestId('learn-why').click();
  await toast.getByTestId('learn-why-open').click();
  await expect(page.getByTestId('lesson-card')).toBeVisible();
  await expect(toast).toHaveCount(0);
});
