/**
 * UI sweep (Steve: "Check the ui for anything sized wrong or incorrect"). Visits every screen and state at
 * 900x600, 1093x614, 1280x720, 1366x768, 1920x1080 and 1366x768 at deviceScaleFactor 2, in both themes, and runs the audit in
 * e2e/ui-audit.ts on each: overflow, text cut short, overlapping controls, controls under 24 px, text under
 * 12 px, things off screen that can't be reached, WCAG AA contrast and stretched icons.
 *
 * A finding fails the test unless the allow-list below names it, with the reason it is intended.
 *
 * Screens: Home (with Example pedals), the welcome, the editor empty and with Awkward Teen Phase, every bottom
 * tab, the inspector for every block (fixed values, then every setting on a pot, a switch, a wobble and tap
 * tempo, which covers the pot-zone list and the switch off/on menus), the glossary popover, "Save first?",
 * "Send to a client…",
 * the lessons menu, an open lesson card and the live guitar panel.
 *
 * Set SWEEP_REPORT=<file> to also write every finding (allowed ones too) as JSON.
 */
import { appendFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { auditPage, type Issue, type IssueKind } from './ui-audit.ts';

// Chromium's fake capture device stands in for an audio interface, so the live guitar panel lists one.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

// The eight window sizes and themes are independent: run them side by side.
test.describe.configure({ mode: 'parallel' });

const SIZES = [
  { width: 1280, height: 720, dpr: 1 },
  { width: 1366, height: 768, dpr: 1 },
  { width: 1920, height: 1080, dpr: 1 },
  { width: 1366, height: 768, dpr: 2 },
  // A 1366x768 laptop at Windows' 125% scaling, and the narrowest window the desktop app allows (minWidth).
  { width: 1093, height: 614, dpr: 1 },
  { width: 900, height: 600, dpr: 1 },
] as const;

/**
 * Intended cases. Each entry matches findings by kind, element path (regex) and optionally screen (regex).
 * Keep the reason: it is the review record for why this is not a bug.
 */
const ALLOW: { kind: IssueKind; el: RegExp; screen?: RegExp; why: string }[] = [
  // Empty on purpose: every finding of the first sweep (2026-12-08) was a real problem and was fixed. The
  // audit itself skips what is intended everywhere (see e2e/ui-audit.ts): the canvas panning, popovers and
  // menus covering what is under them, glossary words inside sentences, and icons hidden from screen readers
  // (3:1). Add an entry here only with the reason it is not a bug, e.g.
  //   { kind: 'small-text', el: /react-flow__attribution/, why: 'third-party credit, styled by the library' },
  {
    kind: 'small-target',
    el: /data-testid=port-/,
    screen: /Awkward Teen Phase|editor bypassed|live guitar|send to a client/,
    why: "In a short window (614 px) the recipe is taller than the canvas, so a block's port can sit just above the bottom tabs. The canvas pans: dragging it up moves the port away from the tabs.",
  },
];

interface Found extends Issue {
  screen: string;
}

class Sweep {
  found: Found[] = [];
  constructor(
    readonly page: Page,
    readonly tag: string,
  ) {}

  /** Audit what is on screen now (optionally only inside `scope`). */
  async check(screen: string, scope: string | null = null) {
    await this.page.waitForTimeout(150); // let transitions and layout settle
    const t0 = Date.now();
    const issues = await this.page.evaluate(auditPage, scope);
    if (process.env.SWEEP_DEBUG)
      console.log(`${this.tag} ${screen}: ${issues.length} in ${Date.now() - t0} ms`);
    for (const i of issues) this.found.push({ ...i, screen });
  }

  report() {
    const isAllowed = (f: Found) =>
      ALLOW.some((a) => a.kind === f.kind && a.el.test(f.el) && (!a.screen || a.screen.test(f.screen)));
    const bad = this.found.filter((f) => !isAllowed(f));
    // One line per distinct problem (the same element on many screens is one problem).
    const key = (f: Found) => `${f.kind} ${f.el} ${f.detail.replace(/\d+(\.\d+)?/g, '#')}`;
    const seen = new Map<string, Found[]>();
    for (const f of bad) seen.set(key(f), [...(seen.get(key(f)) ?? []), f]);
    const lines = [...seen.values()].map(
      (fs) =>
        `${fs[0]!.kind}: ${fs[0]!.el} "${fs[0]!.text}": ${fs[0]!.detail} [${[...new Set(fs.map((f) => f.screen))].slice(0, 4).join(', ')}${fs.length > 4 ? ', …' : ''}]`,
    );
    if (process.env.SWEEP_REPORT)
      appendFileSync(
        process.env.SWEEP_REPORT,
        JSON.stringify({ tag: this.tag, found: this.found.map((f) => ({ ...f, allowed: isAllowed(f) })) }) +
          '\n',
      );
    return lines;
  }
}

async function setTheme(page: Page, theme: 'dark' | 'light') {
  if (theme === 'light') await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

const BLOCK_TYPES = async (page: Page) =>
  page
    .locator('[data-testid^="palette-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice('palette-'.length)));

/** Every bindable setting of the selected block onto `kind` (where it offers it). Returns how many changed. */
async function bindAll(page: Page, kind: 'pot' | 'switch' | 'lfo' | 'tap') {
  const pickers = page.locator('.inspector [data-testid^="source-"]');
  const n = await pickers.count();
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const sel = pickers.nth(i);
    const offers = await sel
      .locator('option')
      .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    if (!offers.includes(kind)) continue;
    await sel.selectOption(kind);
    changed++;
  }
  return changed;
}

async function editorTabs(s: Sweep, prefix: string) {
  for (const tab of ['code', 'resources', 'sim', 'snapshots', 'pedal']) {
    await s.page.getByTestId(`tab-${tab}`).click();
    await s.check(`${prefix} tab ${tab}`);
  }
  await s.page.getByTestId('tab-sim').click();
}

for (const size of SIZES) {
  for (const theme of ['dark', 'light'] as const) {
    const tag = `${size.width}x${size.height}@${size.dpr}x ${theme}`;
    test.describe(tag, () => {
      test.use({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: size.dpr,
      });

      test(`UI sweep ${tag}`, async ({ page }) => {
        test.setTimeout(600_000);
        const s = new Sweep(page, tag);
        await page.addInitScript(() => {
          if (sessionStorage.getItem('seeded')) return;
          localStorage.setItem('fxstudio.learnMode', 'experienced');
          localStorage.setItem('fxstudio.startScreen', 'home');
          sessionStorage.setItem('seeded', '1');
        });
        await page.goto('/');
        // Home opens on launch, over the theme button: set the theme in the editor, then come back.
        await expect(page.getByTestId('home')).toBeVisible();
        await page.getByTestId('home-back').click();
        await setTheme(page, theme);
        await page.getByTestId('home-button').click();

        // ---------- Home and the welcome ----------
        await expect(page.getByTestId('home')).toBeVisible();
        await expect(page.getByTestId('home-recipes')).toBeVisible();
        await s.check('home');
        await page.locator('.home').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await s.check('home scrolled');
        await page.getByTestId('home-welcome').click();
        await expect(page.getByTestId('welcome')).toBeVisible();
        await s.check('welcome');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('welcome')).toBeHidden();
        await page.getByTestId('home-back').click();
        await expect(page.getByTestId('home')).toBeHidden();

        // ---------- Empty editor, every tab ----------
        await s.check('editor empty');
        await editorTabs(s, 'empty');
        await page.getByTestId('lessons-menu').click();
        await s.check('lessons menu');
        await page.keyboard.press('Escape');

        // ---------- The inspector for every block ----------
        const types = await BLOCK_TYPES(page);
        expect(types.length).toBeGreaterThan(20);
        for (const type of types) {
          await page.getByTestId(`palette-${type}`).click();
          await expect(page.getByTestId('one-liner')).toBeVisible();
          await s.check(`inspector ${type}`, '.inspector');
          for (const kind of ['pot', 'switch', 'lfo', 'tap'] as const) {
            if ((await bindAll(page, kind)) > 0) await s.check(`inspector ${type} on ${kind}`, '.inspector');
          }
          // Learn more and Under the hood open.
          await page.locator('.learn-more > summary').click();
          await page.locator('.under-the-hood > summary').click();
          await s.check(`inspector ${type} learn more`, '.inspector');
          await page.locator('.learn-more > summary').click();
          await page.keyboard.press('Delete');
        }

        // ---------- A small patch: canvas blocks and the glossary popover ----------
        await page.getByTestId('palette-io.input').click();
        await page.getByTestId('palette-mod.chorus').click();
        await page.getByTestId('palette-io.output').click();
        await page.getByRole('button', { name: 'Fit all' }).click();
        await s.check('editor 3 blocks');
        await page.locator('.react-flow__node[data-id="chorus-1"]').click();
        await page.locator('.learn-more > summary').click();
        const term = page.locator('.inspector .term:visible').first();
        await expect(term).toBeVisible();
        await term.hover();
        await expect(page.getByTestId('term-pop')).toBeVisible();
        await s.check('glossary popover');
        await page.mouse.move(5, 300);
        await page.locator('.learn-more > summary').click();

        // ---------- Save first?, then Awkward Teen Phase ----------
        await page.getByTestId('home-button').click();
        await page.getByTestId('home-recipe-open-awkward-teen-phase').click();
        await expect(page.getByTestId('save-first')).toBeVisible();
        await s.check('save first');
        await page.getByTestId('save-first-discard').click();
        await expect(page.getByTestId('home')).toBeHidden();
        await page.waitForTimeout(300);
        await s.check('editor Awkward Teen Phase');
        await editorTabs(s, 'Awkward Teen Phase');
        // Whole pedal Off: the top bar shows "Bypassed".
        await page.getByTestId('bypass').click();
        await expect(page.getByTestId('bypassed')).toBeVisible();
        await s.check('editor bypassed');
        await page.getByTestId('bypass').click();
        // "Send to a client…" (Simulator tab; editorTabs ends there): the dialog with the recipe's 9 labels.
        await page.getByTestId('send-client').click();
        await expect(page.getByTestId('send-client-dialog')).toBeVisible();
        await s.check('send to a client');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('send-client-dialog')).toBeHidden();
        for (const node of await page
          .locator('.react-flow__node')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-id')!))) {
          await page.locator(`.react-flow__node[data-id="${node}"]`).click();
          await s.check(`Awkward Teen Phase inspector ${node}`, '.inspector');
        }

        // ---------- Live guitar panel ----------
        await page.getByTestId('source').selectOption('live');
        await expect(page.getByTestId('live-panel')).toBeVisible();
        await s.check('live guitar panel');
        await page.getByTestId('live-help').click();
        await s.check('live guitar help');
        await page.getByTestId('live-done').click();
        await s.check('live guitar strip');
        await page.getByTestId('source').selectOption('clip:guitar-riff');

        // ---------- A lesson card ----------
        await page.getByTestId('lessons-menu').click();
        await page.getByTestId('lesson-u2-l1-tremolo').click();
        if (await page.getByTestId('save-first').isVisible())
          await page.getByTestId('save-first-discard').click();
        await expect(page.getByTestId('lesson-card')).toBeVisible();
        await s.check('lesson card');
        await page.getByTestId('lesson-hint').click();
        await s.check('lesson card with hint');

        const problems = s.report();
        console.log(`${tag}: ${s.found.length} findings, ${problems.length} not allowed`);
        expect(problems, problems.join('\n')).toEqual([]);
      });
    });
  }
}
