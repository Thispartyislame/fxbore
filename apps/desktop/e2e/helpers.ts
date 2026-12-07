/** Shared Playwright helpers: drive the editor the way a user does (mouse drags, clicks, typing). */
import { expect, type Locator, type Page } from '@playwright/test';

/** Open the app as a returning, experienced user (no welcome dialog, no tour). */
export async function openApp(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('fxstudio.learnMode', 'experienced');
    localStorage.setItem('fxstudio.startScreen', 'editor');
  });
  await page.goto('/');
}

/** Drag a palette item onto the canvas at a point relative to the canvas' top-left corner. */
export async function dropBlock(page: Page, type: string, x: number, y: number) {
  await page
    .getByTestId(`palette-${type}`)
    .dragTo(page.locator('.canvas-wrap'), { targetPosition: { x, y } });
}

/** Drag a wire from one handle to another with the mouse. */
export async function wire(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

export const port = (page: Page, node: string, dir: 'in' | 'out', id: string) =>
  page.getByTestId(`node-${node}`).getByTestId(`port-${dir}-${id}`);

export async function buildInputGainOutput(page: Page) {
  await openApp(page);
  await dropBlock(page, 'io.input', 120, 120);
  await dropBlock(page, 'util.gain', 420, 120);
  await dropBlock(page, 'io.output', 720, 120);
  await wire(page, port(page, 'input-1', 'out', 'l'), port(page, 'gain-1', 'in', 'in'));
  await wire(page, port(page, 'gain-1', 'out', 'out'), port(page, 'output-1', 'in', 'l'));
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
}

/** Type a value into a number setting in the inspector (its text box is labelled "<Label> value in <unit>"). */
export async function setNumber(page: Page, label: RegExp | string, value: number) {
  const field = page.getByLabel(label);
  await field.fill(String(value));
  await field.press('Enter');
}

/** Read a dB attribute ("-inf" or a number). */
export async function dbAttr(loc: Locator, name = 'data-peak-db'): Promise<number> {
  const v = await loc.getAttribute(name);
  return v === '-inf' || v === null ? -Infinity : Number(v);
}

/** Peak output level the Simulator tab last reported, in dBFS. */
export const peakDb = (page: Page) => dbAttr(page.getByTestId('out-meter'));

/** Collect `n` readings of an attribute, `everyMs` apart. */
export async function sample(loc: Locator, n: number, everyMs: number, name = 'data-peak-db') {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(await dbAttr(loc, name));
    await loc.page().waitForTimeout(everyMs);
  }
  return out;
}

/** Read a Playwright download as text. */
export async function downloadText(d: { createReadStream(): Promise<NodeJS.ReadableStream> }) {
  const chunks: Buffer[] = [];
  for await (const c of await d.createReadStream()) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString();
}

/**
 * Every value a dB attribute takes over `ms` milliseconds (recorded in the page by a MutationObserver, so
 * no meter report is missed). For a looping clip, `ms` longer than the loop catches its loudest moment.
 */
export async function peaksOver(loc: Locator, ms: number, name = 'data-peak-db'): Promise<number[]> {
  const raw = await loc.evaluate(
    (el, [wait, attr]) =>
      new Promise<(string | null)[]>((resolve) => {
        const seen: (string | null)[] = [el.getAttribute(attr)];
        const mo = new MutationObserver(() => seen.push(el.getAttribute(attr)));
        mo.observe(el, { attributes: true, attributeFilter: [attr] });
        setTimeout(() => {
          mo.disconnect();
          resolve(seen);
        }, wait);
      }),
    [ms, name] as [number, string],
  );
  return raw.map((v) => (v === '-inf' || v === null ? -Infinity : Number(v)));
}

/** Loudest level over a whole loop of the 4-second built-in clips (guitar-riff). */
export const loopMaxDb = async (loc: Locator) => Math.max(...(await peaksOver(loc, 4300)));

/** Pick what goes into the Simulator ("What goes in"), e.g. 'test:sine' or 'clip:guitar-riff'. */
export async function pickSource(page: Page, key: string) {
  await page.getByTestId('source').selectOption(key);
}
