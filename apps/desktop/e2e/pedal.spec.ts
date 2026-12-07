/**
 * The "Real pedal" tab.
 *  - Browser build (no desktop shell): explains that writing to a pedal needs the desktop app and offers the
 *    program as a download, byte-identical to Export .hex.
 *  - Desktop build, simulated: a stand-in for the Tauri shell's commands (the ones `createTauriFileSystemPort`
 *    and `createTauriSaveFile` call) keeps a pretend Sandbox drive in memory. The page runs the real backend,
 *    so this checks the panel end to end: nothing is written until a button is pressed, Audition writes
 *    output.hex, Stop empties it, Flash asks first and removes the slot file only after the user's answer.
 *
 * Screenshot of the panel (desktop, waiting for the answer about the light) when SCREENSHOT=1:
 *   SCREENSHOT=1 pnpm exec playwright test e2e/pedal.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { buildInputGainOutput, downloadText } from './helpers.ts';

const ROOT = '/media/u/SANDBOX-FX';

test.use({ deviceScaleFactor: process.env.SCREENSHOT === '1' ? 2 : 1 });

interface FakeCall {
  cmd: string;
  args: Record<string, unknown>;
}

/** Install a pretend desktop shell with one Sandbox drive, before the app's scripts run. */
async function fakeDesktop(page: Page) {
  await page.addInitScript((root: string) => {
    const files = new Map<string, { name: string; contents: string }>();
    const put = (name: string, contents: string) =>
      files.set(`${root}/${name}`.toLowerCase(), { name, contents });
    put('code.py', '# firmware');
    put('boot.py', '');
    put('hardware_id.json', JSON.stringify({ device_type: 'FXCore Sandbox' }));
    const calls: { cmd: string; args: Record<string, unknown> }[] = [];
    const programFile = (path: string) => {
      const name = path.slice(root.length + 1);
      if (!path.startsWith(`${root}/`) || !/^(output\.hex|[0-9A-Fa-f]\.[hH][eE][xX])$/.test(name))
        throw new Error(`${path}: not a Sandbox program file`);
      return name;
    };
    const w = window as unknown as Record<string, unknown>;
    w.__fakeCalls = calls;
    w.__fakeFiles = () => Object.fromEntries([...files.values()].map((f) => [f.name, f.contents]));
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        const path = String(args.path ?? '');
        switch (cmd) {
          case 'list_volumes':
            return [{ path: root, label: 'SANDBOX-FX' }];
          case 'path_exists':
            return path.toLowerCase() === root.toLowerCase() || files.has(path.toLowerCase());
          case 'read_text_file': {
            const f = files.get(path.toLowerCase());
            if (!f) throw new Error(`ENOENT ${path}`);
            return f.contents;
          }
          case 'list_dir':
            return [...files.values()].map((f) => f.name).sort();
          case 'write_file_atomic':
            put(programFile(path), String(args.contents));
            return null;
          case 'remove_program_file':
            programFile(path);
            return files.delete(path.toLowerCase());
          case 'save_text_file':
            return `/home/me/${String(args.suggestedName)}.${String(args.extension)}`;
          default:
            throw new Error(`unknown command ${cmd}`);
        }
      },
    };
  }, ROOT);
}

const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __fakeCalls: FakeCall[] }).__fakeCalls);
const writes = async (page: Page) =>
  (await calls(page)).filter((c) => c.cmd === 'write_file_atomic' || c.cmd === 'remove_program_file');
const driveFiles = (page: Page) =>
  page.evaluate(() => (window as unknown as { __fakeFiles(): Record<string, string> }).__fakeFiles());

/** The .hex Export writes for the patch on the canvas (browser download), to compare with what the pedal got. */
async function exportedHex(page: Page): Promise<string> {
  await page.getByTestId('tab-code').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-hex').click()]);
  return downloadText(dl);
}

test('browser build: explains the desktop app is needed and offers the same .hex as Export', async ({
  page,
}) => {
  await buildInputGainOutput(page);
  const hex = await exportedHex(page);
  await page.getByTestId('tab-pedal').click();
  const panel = page.getByTestId('pedal-panel');
  await expect(panel).toHaveAttribute('data-mode', 'browser');
  await expect(page.getByTestId('pedal-needs-desktop')).toContainText('desktop app');
  await expect(page.getByTestId('pedal-manual-steps')).toContainText('output.hex');
  await expect(page.getByTestId('pedal-manual-steps')).toContainText('After each copy, unplug the pedal');
  await expect(page.getByTestId('pedal-audition')).toHaveCount(0);
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('pedal-download-hex').click(),
  ]);
  expect(dl.suggestedFilename()).toMatch(/\.hex$/);
  expect(await downloadText(dl)).toBe(hex);
  // The honest list of what nobody has checked on a real pedal yet.
  await page.getByTestId('pedal-unverified').locator('summary').click();
  await expect(page.getByTestId('pedal-unverified')).toContainText('needs unplugging');
});

test('desktop build (simulated shell): audition, stop, flash with confirm, cancel and answer', async ({
  page,
}) => {
  await fakeDesktop(page);
  await buildInputGainOutput(page);
  await page.getByTestId('tab-pedal').click();
  await expect(page.getByTestId('pedal-panel')).toHaveAttribute('data-mode', 'desktop');
  // Nothing has been read or written just by opening the tab.
  await expect(page.getByTestId('pedal-audition')).toBeDisabled();
  expect(await writes(page)).toEqual([]);

  await page.getByTestId('pedal-scan').click();
  await expect(page.getByTestId('pedal-device')).toContainText('Sandbox pedal (SANDBOX-FX)');
  await expect(page.getByTestId('pedal-state')).toHaveAttribute('data-audition', 'no');
  expect(await writes(page)).toEqual([]);

  // Audition (the primary button) writes exactly the program Export makes, to output.hex.
  await page.getByTestId('pedal-audition').click();
  await expect(page.getByTestId('pedal-guide-audition')).toContainText('pulses red');
  // Replugging is part of the normal flow, shown as its own highlighted step.
  await expect(page.getByTestId('pedal-guide-audition').getByTestId('pedal-replug')).toContainText(
    'unplug the pedal',
  );
  await expect(page.getByTestId('pedal-state')).toHaveAttribute('data-audition', 'yes');
  const auditioned = (await driveFiles(page))['output.hex'];

  // Stop empties it.
  await page.getByTestId('pedal-stop').click();
  await expect(page.getByTestId('pedal-guide-stop')).toBeVisible();
  await expect(page.getByTestId('pedal-state')).toHaveAttribute('data-audition', 'no');
  expect((await driveFiles(page))['output.hex']).toBe('');

  // Flash asks first; Cancel writes nothing.
  await page.getByTestId('pedal-slot').selectOption('3');
  await page.getByTestId('pedal-flash').click();
  await expect(page.getByTestId('pedal-confirm')).toContainText('slot 3');
  const before = (await writes(page)).length;
  await page.getByTestId('pedal-flash-cancel').click();
  await expect(page.getByTestId('pedal-confirm')).toHaveCount(0);
  expect((await writes(page)).length).toBe(before);

  // Confirm writes 3.hex and asks about the light.
  await page.getByTestId('pedal-flash').click();
  await page.getByTestId('pedal-flash-confirm').click();
  await expect(page.getByTestId('pedal-guide-flash-pending')).toContainText('solid green');
  await expect(page.getByTestId('pedal-guide-flash-pending').getByTestId('pedal-replug')).toContainText(
    'usually needed',
  );
  await expect(page.getByTestId('pedal-ask-3')).toBeVisible();
  expect((await driveFiles(page))['3.hex']).toBe(auditioned);

  // While 3.hex waits for an answer, Audition is refused with a plain message and a next step.
  await page.getByTestId('pedal-audition').click();
  await expect(page.getByTestId('pedal-problem')).toHaveAttribute('data-code', 'PROG_SLOT_FILES_PENDING');
  await expect(page.getByTestId('pedal-problem')).toContainText('What to do');
  await page.getByTestId('pedal-problem-dismiss').click();

  // With the tab scrolled to the top, the question about the light is in view in the 300 px dock: it is
  // pinned above the steps while the flash waits for an answer.
  await page.locator('#panel-pedal').evaluate((el) => (el.scrollTop = 0));
  await expect(page.getByTestId('pedal-ask-3')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('pedal-answer-green')).toBeInViewport({ ratio: 1 });

  if (process.env.SCREENSHOT === '1') {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: 'docs/screenshot-pedal.png' });
  }

  // "Yes, it turned green" removes the slot file.
  await page.getByTestId('pedal-answer-green').click();
  await expect(page.getByTestId('pedal-guide-flash-done')).toContainText('Slot 3 saved');
  expect(Object.keys(await driveFiles(page)).sort()).toEqual([
    'boot.py',
    'code.py',
    'hardware_id.json',
    'output.hex',
  ]);

  // The program that went to the pedal is the one Export .hex makes for this patch (here through the
  // simulated native save dialog).
  await page.getByTestId('tab-code').click();
  await page.getByTestId('export-hex').click();
  await expect(page.getByTestId('notice')).toContainText('Saved to');
  const saved = (await calls(page)).filter((c) => c.cmd === 'save_text_file').at(-1)!;
  expect(auditioned).toBe(String(saved.args.contents));
  expect(auditioned).toMatch(/^:/);
});

test('desktop build (simulated shell): Save and Export use the native save dialog, not a download', async ({
  page,
}) => {
  await fakeDesktop(page);
  await buildInputGainOutput(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByTestId('save').click();
  await expect(page.getByTestId('notice')).toContainText('Saved to /home/me/');
  await page.getByTestId('tab-code').click();
  await page.getByTestId('export-hex').click();
  await expect(page.getByTestId('notice')).toContainText('.hex');
  const saves = (await calls(page)).filter((c) => c.cmd === 'save_text_file');
  expect(saves.map((c) => c.args.extension)).toEqual(['fxstudio', 'hex']);
  expect(JSON.parse(String(saves[0]!.args.contents)).format).toBe('fxstudio');
  expect(String(saves[1]!.args.contents)).toMatch(/^:/);
  expect(downloads).toBe(0);
});
