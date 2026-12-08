/**
 * M2 editor features, all on the real pipeline: canvas layout, sample-rate changes, "Hear it", export.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  buildInputGainOutput,
  dbAttr,
  downloadText,
  dropBlock,
  loopMaxDb,
  openApp,
  peakDb,
  peaksOver,
  sample,
  setNumber,
} from './helpers.ts';

test('zoom buttons never cover a block: a Pot in the bottom-left corner shows every setting', async ({
  page,
}) => {
  await openApp(page);
  const wrap = page.locator('.canvas-wrap');
  const w = (await wrap.boundingBox())!;
  await dropBlock(page, 'control.pot', 100, w.height - 150);
  const node = page.getByTestId('node-pot-1');
  await expect(node).toBeVisible();

  // The view buttons live in their own strip above the canvas, not on top of it.
  const bar = (await page.getByTestId('canvas-toolbar').boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(w.y + 0.5);
  await expect(page.locator('.react-flow__controls')).toHaveCount(0);

  // Every settings row that is on screen is what you'd click there (nothing drawn over it).
  const rows = node.locator('.block-params li');
  await expect(rows).toHaveCount(6);
  let checked = 0;
  for (let i = 0; i < 6; i++) {
    const b = (await rows.nth(i).boundingBox())!;
    const cx = b.x + 12;
    const cy = b.y + b.height / 2;
    if (cy > w.y + w.height - 2) continue;
    const inside = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-testid="node-pot-1"]'),
      [cx, cy],
    );
    expect(inside, `row ${i} (${await rows.nth(i).textContent()}) is covered`).toBe(true);
    checked++;
  }
  expect(checked).toBeGreaterThanOrEqual(5);

  // The buttons still work.
  const zoom = () =>
    page.locator('.react-flow__viewport').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const before = await zoom();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(zoom).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(zoom).toBeLessThan(before);
});

test('changing the sample rate closes the old AudioContext and plays on a new one at the new rate', async ({
  page,
}) => {
  // Record every AudioContext the page makes.
  await page.addInitScript(() => {
    const Orig = window.AudioContext;
    const made: AudioContext[] = [];
    (window as unknown as { __ctxs: AudioContext[] }).__ctxs = made;
    window.AudioContext = class extends Orig {
      constructor(o?: AudioContextOptions) {
        super(o);
        made.push(this);
      }
    } as typeof AudioContext;
  });
  await buildInputGainOutput(page);
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('source').selectOption('test:sine'); // the -12 dBFS test tone
  await page.getByTestId('play').click();
  const status = page.getByTestId('sim-status');
  await expect(status).toHaveAttribute('data-rate', '48000');
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeGreaterThan(-12.5);

  // Save, change the project's sample rate to 44.1 kHz, open it again while playing.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  const json = JSON.parse(await downloadText(dl));
  json.patch.globals.sampleRate = 44100;
  await page.getByTestId('open-file').setInputFiles({
    name: 'p.fxstudio',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(json)),
  });

  await expect(status).toHaveAttribute('data-rate', '44100');
  await expect(page.getByTestId('play')).toHaveText('■ Stop');
  const ctxs = () =>
    page.evaluate(() =>
      (window as unknown as { __ctxs: AudioContext[] }).__ctxs.map((c) => [c.sampleRate, c.state]),
    );
  await expect.poll(ctxs).toEqual([
    [48000, 'closed'],
    [44100, 'running'],
  ]);
  // The new program is loaded and the level is right (-12 dBFS sine through 0 dB gain).
  await expect(status).toHaveAttribute('data-loaded', /^[0-9a-f]{64}$/);
  await expect(page.getByTestId('code')).toContainText('Sample rate: 44100 Hz');
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeGreaterThan(-12.5);
  expect(await peakDb(page)).toBeLessThan(-11.5);
});

test('Hear it: Gain at -6 dB plays the guitar riff 6 dB quieter "after" than "before"', async ({ page }) => {
  await openApp(page);
  await dropBlock(page, 'util.gain', 300, 150);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -6);
  const hear = page.getByTestId('hear-it');
  await page.getByTestId('hear-it-mine').check();
  // The built-in guitar riff (A4's synthesized clip, peak -6.02 dBFS) is the default sound.
  await expect(page.getByTestId('hear-it-source')).toHaveValue('clip:guitar-riff');

  // "This block: Off" picks the sound going in; it never starts playback by itself.
  const bypass = page.getByTestId('hear-it-bypass');
  await bypass.click();
  await expect(bypass).toHaveText('This block: Off');
  await expect(bypass).toHaveAttribute('aria-checked', 'false');
  await expect(hear).toHaveAttribute('data-state', 'stopped');
  await page.getByTestId('hear-it-play').click();
  await expect(hear).toHaveAttribute('data-state', 'before');
  await expect.poll(() => dbAttr(hear), { timeout: 5000 }).toBeGreaterThan(-60);
  const before = await loopMaxDb(hear);

  await bypass.click();
  await expect(bypass).toHaveText('This block: On');
  await expect(hear).toHaveAttribute('data-state', 'after');
  await page.waitForTimeout(200);
  const after = await loopMaxDb(hear);
  console.log(`Hear it, Gain -6 dB on guitar-riff: loudest before ${before} dBFS, after ${after} dBFS`);
  expect(before).toBeGreaterThan(-6.3);
  expect(before).toBeLessThan(-5.8);
  expect(after - before).toBeGreaterThan(-6.3);
  expect(after - before).toBeLessThan(-5.7);
  await expect(hear).not.toContainText('steady tone instead');

  // Stop.
  await page.getByTestId('hear-it-play').click();
  await expect(hear).toHaveAttribute('data-state', 'stopped');
});

test("Hear it: a Tremolo's level goes up and down over time; before it, the level is steady", async ({
  page,
}) => {
  await openApp(page);
  await dropBlock(page, 'mod.tremolo', 300, 150);
  await page.getByTestId('node-tremolo-1').click();
  const hear = page.getByTestId('hear-it');
  // A steady tone makes the wobble measurable (the riff's own notes rise and fall).
  await page.getByTestId('hear-it-source').selectOption('test:sine');
  await page.getByTestId('hear-it-play').click();
  await expect(hear).toHaveAttribute('data-state', 'after');
  await expect.poll(() => dbAttr(hear), { timeout: 5000 }).toBeGreaterThan(-60);

  const after = await sample(hear, 40, 37);
  const swing = Math.max(...after) - Math.min(...after);
  await page.getByTestId('hear-it-bypass').click();
  await expect(hear).toHaveAttribute('data-state', 'before');
  await page.waitForTimeout(200);
  const before = await sample(hear, 20, 37);
  const steady = Math.max(...before) - Math.min(...before);
  console.log(`Hear it, Tremolo: after swings ${swing.toFixed(1)} dB, before ${steady.toFixed(2)} dB`);
  expect(swing).toBeGreaterThan(6);
  expect(steady).toBeLessThan(0.5);
});

test('Hear it and Play share the speakers: starting one stops the other', async ({ page }) => {
  await buildInputGainOutput(page);
  await page.getByTestId('tab-sim').click();
  await page.getByTestId('source').selectOption('test:sine'); // the -12 dBFS test tone
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('■ Stop');

  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('hear-it-play').click();
  await expect(page.getByTestId('hear-it')).toHaveAttribute('data-state', 'after');
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');

  await page.getByTestId('play').click();
  await expect(page.getByTestId('hear-it')).toHaveAttribute('data-state', 'stopped');
  // The patch (0 dB) plays again, not the demo (-12 dB).
  await expect.poll(() => peakDb(page), { timeout: 5000 }).toBeGreaterThan(-12.5);
});

test('the Simulator plays the built-in guitar riff by default, through the real program', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('source')).toHaveValue('clip:guitar-riff');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-sim', 'ok');
  // A4's clips peak at -6.02 dBFS; Gain 0 dB leaves that unchanged.
  const riff = await loopMaxDb(page.getByTestId('out-meter'));
  console.log(`guitar-riff through Gain 0 dB: loudest ${riff} dBFS`);
  expect(riff).toBeGreaterThan(-6.3);
  expect(riff).toBeLessThan(-5.8);
  // Switching sound while playing is heard straight away: the -12 dBFS test tone.
  await page.getByTestId('source').selectOption('test:sine');
  // (The riff has quiet moments, so wait for a steady -12 dBFS, then check it stays there.)
  await expect.poll(async () => Math.abs((await peakDb(page)) + 12) < 0.5, { timeout: 5000 }).toBe(true);
  await page.waitForTimeout(300);
  const steady = await peaksOver(page.getByTestId('out-meter'), 1000);
  expect(Math.min(...steady)).toBeGreaterThan(-12.5);
  expect(Math.max(...steady)).toBeLessThan(-11.5);
});

test('blocks without a sound demo say why', async ({ page }) => {
  await openApp(page);
  await dropBlock(page, 'io.input', 200, 150);
  await page.getByTestId('node-input-1').click();
  await expect(page.getByTestId('hear-it')).toHaveAttribute('data-state', 'unavailable');
  await expect(page.getByTestId('hear-it')).toContainText('no before and after to compare');
});

/** The official assembler (ADR-012), if this machine has it. */
function officialAssembler(): string | null {
  const ref = process.env.FXCORE_REFERENCE_DIR ?? join(process.cwd(), '../../docs/reference');
  const dll = join(ref, 'official-tools-2026.1/FXCore/FXCoreCmdAsm.dll');
  return existsSync(dll) ? dll : null;
}

test('Export .fxc and .hex: the official assembler turns the .fxc into the very same .hex', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -6);
  await page.getByTestId('tab-code').click();

  const [fxcDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-fxc').click()]);
  expect(fxcDl.suggestedFilename()).toBe('Untitled-pedal.fxc');
  const fxc = await downloadText(fxcDl);
  // The .fxc is exactly what the code pane shows.
  const shown = await page.getByTestId('code').locator('code').allTextContents();
  expect(fxc).toBe(shown.join('\n') + '\n');

  const [hexDl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-hex').click()]);
  expect(hexDl.suggestedFilename()).toBe('Untitled-pedal.hex');
  const hex = await downloadText(hexDl);
  expect(hex).toMatch(/^:[0-9A-F]+\r?\n/);
  expect(hex.trimEnd().split(/\r?\n/).at(-1)).toBe(':00000001FF');

  const dll = officialAssembler();
  test.skip(!dll, 'Official FXCore assembler not found (set FXCORE_REFERENCE_DIR, ADR-012)');
  const dir = mkdtempSync(join(tmpdir(), 'fxexport-'));
  try {
    writeFileSync(join(dir, 'p.fxc'), fxc);
    execFileSync('dotnet', [dll!, '-a', 'p.fxc'], { cwd: dir, stdio: 'pipe' });
    const official = readFileSync(join(dir, 'p.hex'), 'utf8');
    console.log(
      `official assembler: ${official.split('\n').length} hex lines, identical: ${official === hex}`,
    );
    expect(hex).toBe(official);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Export is turned off, with the reason, when the patch cannot be built', async ({ page }) => {
  await openApp(page);
  for (let k = 0; k < 5; k++) await dropBlock(page, 'mod.tremolo', 120 + 150 * k, 120 + 60 * k);
  await page.getByTestId('tab-code').click();
  await expect(page.getByTestId('export-hex')).toBeDisabled();
  await expect(page.getByTestId('export-fxc')).toHaveAttribute(
    'title',
    /Fix the problems listed below first/,
  );
});
