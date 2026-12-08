/**
 * UI review fixes (Steve's Windows trial): one clear way to play, less on screen in Learn mode, readable
 * blocks on a 1366 x 768 screen, and a lesson "Next" that clearly reads as disabled.
 */
import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers.ts';

/** Open the editor as a beginner (Learn mode on), skipping the welcome and Home. */
async function openAsBeginner(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'beginner');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
}

async function openTremoloLesson(page: Page) {
  await page.getByTestId('lessons-menu').click();
  await page.getByTestId('lesson-u2-l1-tremolo').click();
  await expect(page.getByTestId('lesson-card')).toContainText('Wobble the volume');
}

/** Visible buttons that look like a main ("primary") play button: accent-filled and starting with ▶. */
const primaryPlayButtons = (page: Page) =>
  page.locator('button.btn-primary:visible').filter({ hasText: /^\s*▶/ });

test('one primary play control: "Play my pedal" in the top bar; "Preview this block" is secondary and never plays at the same time', async ({
  page,
}) => {
  await openAsBeginner(page);
  await openTremoloLesson(page);
  await page.getByTestId('node-trem').click();

  const play = page.getByTestId('play');
  const preview = page.getByTestId('hear-it-play');
  const hear = page.getByTestId('hear-it');
  await expect(play).toHaveText('▶ Play my pedal');
  await expect(preview).toHaveText('▶ Preview this block');
  await expect(page.getByTestId('hear-it')).toContainText(
    'Plays just this block on a test sound, so you can learn what it does. To hear your whole pedal, use Play my pedal.',
  );
  // Play my pedal is in the top bar, and the lesson's highlight points at it.
  await expect(page.locator('header.topbar [data-testid="play"]')).toBeVisible();
  await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', 'transport.play');
  // Exactly one main play button on screen, on every dock tab.
  for (const tab of ['sim', 'snapshots', 'pedal']) {
    await page.getByTestId(`tab-${tab}`).click();
    await expect(primaryPlayButtons(page)).toHaveCount(1);
    await expect(primaryPlayButtons(page).first()).toHaveAttribute('data-testid', 'play');
  }
  // The preview is visibly smaller: smaller text, and not accent-filled.
  const size = async (sel: string) =>
    page.getByTestId(sel).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { font: parseFloat(cs.fontSize), bg: cs.backgroundColor, h: el.getBoundingClientRect().height };
    });
  const p = await size('play');
  const v = await size('hear-it-play');
  console.log(`Play my pedal ${p.font}px/${p.h}px tall on ${p.bg}; Preview ${v.font}px/${v.h}px on ${v.bg}`);
  expect(v.font).toBeLessThan(p.font);
  expect(v.h).toBeLessThan(p.h);
  expect(v.bg).not.toBe(p.bg);

  // The block's On/Off is a switch, not another play button: it doesn't start sound.
  const bypass = page.getByTestId('hear-it-bypass');
  await expect(bypass).toHaveText('This block: On');
  await expect(bypass).toHaveAttribute('role', 'switch');
  await bypass.click();
  await expect(bypass).toHaveText('This block: Off');
  await expect(hear).toHaveAttribute('data-state', 'stopped');
  await expect(play).toHaveText('▶ Play my pedal');
  await bypass.click();

  // Pressing one stops the other, both ways.
  await play.click();
  await expect(play).toHaveText('■ Stop');
  await expect(hear).toHaveAttribute('data-state', 'stopped');
  await preview.click();
  await expect(hear).toHaveAttribute('data-state', 'after');
  await expect(preview).toHaveText('■ Stop preview');
  await expect(play).toHaveText('▶ Play my pedal');
  await play.click();
  await expect(play).toHaveText('■ Stop');
  await expect(hear).toHaveAttribute('data-state', 'stopped');
  await expect(preview).toHaveText('▶ Preview this block');
  await play.click();
  await expect(play).toHaveText('▶ Play my pedal');
});

test('at 1366 x 768 with Learn mode off (everything shown), the top bar still fits on one line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openApp(page);
  await expect(page.getByTestId('budget-chip')).toBeVisible();
  const fit = await page
    .locator('header.topbar')
    .evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  const play = (await page.getByTestId('play').boundingBox())!;
  const bar = (await page.locator('header.topbar').boundingBox())!;
  console.log(`1366 top bar: content ${fit.scroll}px in ${fit.client}px`);
  expect(fit.scroll).toBeLessThanOrEqual(fit.client);
  expect(play.y + play.height).toBeLessThanOrEqual(bar.y + bar.height);
  // Nothing is squeezed on top of anything else: each item ends before the next one starts.
  const boxes = await page.locator('header.topbar > *:visible').evaluateAll((els) =>
    els
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 0)
      .map((r) => [r.left, r.right]),
  );
  for (let i = 1; i < boxes.length; i++)
    expect(boxes[i]![0]!).toBeGreaterThanOrEqual(boxes[i - 1]![1]! - 0.5);
  if (process.env.SCREENSHOT === '1')
    await page.locator('header.topbar').screenshot({ path: 'docs/ui-review/topbar-1366-learn-off.png' });
});

test('the whole-pedal footswitch reads "Whole pedal: On/Off" and explains it is the bypass footswitch', async ({
  page,
}) => {
  await openApp(page);
  await page.getByTestId('tab-sim').click();
  const sw = page.getByTestId('bypass');
  await expect(sw).toHaveText('Whole pedal: On');
  await expect(sw).toHaveAttribute('role', 'switch');
  await expect(sw).toHaveAttribute('title', /bypass footswitch/);
  await sw.click();
  await expect(sw).toHaveText('Whole pedal: Off');
  await expect(sw).toHaveAttribute('aria-checked', 'false');
});

test('Learn mode hides the overview map, the time-per-sample badge and the Code and Chip usage tabs; off brings them back at once', async ({
  page,
}) => {
  await openApp(page); // Learn mode off
  await page.getByTestId('palette-io.input').dragTo(page.locator('.canvas-wrap'), {
    targetPosition: { x: 200, y: 150 },
  });
  const tabs = page.locator('.dock [role="tab"]:visible');
  const expert = async () => {
    await expect(page.locator('.react-flow__minimap')).toBeVisible();
    await expect(page.getByTestId('overview-map')).toBeVisible();
    await expect(page.getByTestId('budget-chip')).toBeVisible();
    await expect(tabs).toHaveText(['Code', 'Chip usage', 'Simulator', 'Snapshots & A/B', 'Real pedal']);
  };
  await expert();
  await page.getByTestId('tab-code').click();

  await page.getByTestId('learn-toggle').click();
  await expect(page.getByTestId('learn-toggle')).toHaveText('Learn mode: On');
  await expect(page.locator('.react-flow__minimap')).toHaveCount(0);
  await expect(page.getByTestId('overview-map')).toHaveCount(0);
  await expect(page.getByTestId('budget-chip')).toHaveCount(0);
  await expect(tabs).toHaveText(['Simulator', 'Snapshots & A/B', 'Real pedal']);
  // The open Code tab was hidden, so the Simulator opens.
  await expect(page.getByTestId('tab-sim')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('pedal')).toBeVisible();

  await page.getByTestId('learn-toggle').click();
  await expect(page.getByTestId('learn-toggle')).toHaveText('Learn mode: Off');
  await expert();
});

test('Learn mode shows a hidden tab while a lesson (here the tour) points at it, then hides it again', async ({
  page,
}) => {
  await openAsBeginner(page);
  await expect(page.getByTestId('tab-code')).toHaveCount(0);
  await page.getByTestId('lessons-menu').click();
  await page.getByRole('menuitem', { name: /Quick tour/ }).click();
  const next = page.getByTestId('lesson-next');
  const step = page.locator('.lesson-body');
  for (const id of ['blocks', 'canvas', 'settings']) {
    await expect(step).toHaveAttribute('data-step', id);
    await expect(page.getByTestId('tab-code')).toHaveCount(0);
    await next.click();
  }
  await expect(step).toHaveAttribute('data-step', 'code');
  await expect(page.getByTestId('tab-code')).toBeVisible();
  await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', 'tab-code');
  await next.click();
  await expect(step).toHaveAttribute('data-step', 'chip');
  await expect(page.getByTestId('tab-resources')).toBeVisible();
  await expect(page.getByTestId('tab-code')).toHaveCount(0);
  await next.click();
  await expect(step).toHaveAttribute('data-step', 'play');
  await expect(page.getByTestId('tab-resources')).toHaveCount(0);
  await expect(page.getByTestId('tour-ring')).toHaveAttribute('data-target', 'transport.play');
});

/** The smallest font size, in screen px, of any text on the blocks on the canvas (font size x zoom). */
async function smallestBlockTextPx(page: Page) {
  return page.evaluate(() => {
    const vp = document.querySelector('.react-flow__viewport') as HTMLElement;
    const zoom = new DOMMatrixReadOnly(getComputedStyle(vp).transform).a;
    let min = Infinity;
    for (const el of Array.from(document.querySelectorAll('.react-flow__node *'))) {
      const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (hasText) min = Math.min(min, parseFloat(getComputedStyle(el).fontSize) * zoom);
    }
    return { min, zoom };
  });
}

test('at 1366 x 768, fit to view keeps the text on blocks at 12 px or more, and the overview map is small', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openApp(page); // Learn mode off, so the overview map shows
  await openTremoloLesson(page);
  await page.waitForTimeout(400); // the fit runs 50 ms after the patch loads
  const opened = await smallestBlockTextPx(page);
  await page.getByRole('button', { name: 'Fit all' }).click();
  const fitted = await smallestBlockTextPx(page);
  console.log(
    `1366x768 Tremolo lesson: smallest block text ${opened.min.toFixed(2)} px when opened (zoom ${opened.zoom.toFixed(3)}), ${fitted.min.toFixed(2)} px after Fit all (zoom ${fitted.zoom.toFixed(3)})`,
  );
  expect(opened.min).toBeGreaterThanOrEqual(11.95);
  expect(fitted.min).toBeGreaterThanOrEqual(11.95);
  // Input (where the signal starts) is in view; the rest is reached by dragging the canvas.
  const canvas = (await page.locator('.canvas-wrap').boundingBox())!;
  const input = (await page.getByTestId('node-in').boundingBox())!;
  expect(input.x).toBeGreaterThanOrEqual(canvas.x);

  const map = (await page.locator('.react-flow__minimap').boundingBox())!;
  const share = (map.width * map.height) / (canvas.width * canvas.height);
  console.log(
    `overview map ${map.width}x${map.height} on a ${canvas.width.toFixed(0)}x${canvas.height.toFixed(0)} canvas: ${(share * 100).toFixed(1)}% of it`,
  );
  expect(share).toBeLessThan(0.06);
});

/** WCAG contrast ratio between two `rgb(...)` colours. */
function contrast(a: string, b: string) {
  const lum = (c: string) => {
    const [r, g, bl] = c
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number) as [number, number, number];
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

for (const theme of ['dark', 'light'] as const) {
  test(`lesson card (${theme}): no filler line, and a disabled Next that is grey, readable and marked aria-disabled`, async ({
    page,
  }) => {
    await openAsBeginner(page);
    if (theme === 'light') await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await openTremoloLesson(page);
    const card = page.getByTestId('lesson-card');
    await expect(card).not.toContainText('Your turn');
    await expect(page.getByTestId('lesson-goal')).toHaveCount(0);

    const next = page.getByTestId('lesson-next');
    await expect(next).toBeDisabled();
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    const look = () =>
      next.evaluate((el) => {
        const cs = getComputedStyle(el);
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        const probe = document.createElement('span');
        probe.style.color = accent;
        document.body.append(probe);
        const accentRgb = getComputedStyle(probe).color;
        probe.remove();
        return { bg: cs.backgroundColor, fg: cs.color, opacity: cs.opacity, accentRgb };
      });
    const off = await look();
    const ratio = contrast(off.fg, off.bg);
    console.log(
      `${theme}: disabled Next text ${off.fg} on ${off.bg} (contrast ${ratio.toFixed(2)}:1, opacity ${off.opacity}); accent ${off.accentRgb}`,
    );
    expect(off.bg).not.toBe(off.accentRgb); // grey, not a pale accent
    expect(off.opacity).toBe('1');
    expect(ratio).toBeGreaterThanOrEqual(4.5); // the word "Next" is still easy to read

    // Meet the goal: Next turns into the accent main button, and the card says so (and compacts).
    await page.getByTestId('play').click();
    await expect(next).toBeEnabled();
    await expect(next).toHaveAttribute('aria-disabled', 'false');
    await expect(page.getByTestId('lesson-goal')).toHaveText('✓ Nice! Press Next.');
    await expect(page.getByTestId('lesson-hint')).toHaveCount(0);
    await expect(page.getByTestId('lesson-skip')).toHaveCount(0);
    const on = await look();
    console.log(`${theme}: enabled Next ${on.fg} on ${on.bg}`);
    expect(on.bg).toBe(on.accentRgb);
    await page.getByTestId('play').click();
  });
}
