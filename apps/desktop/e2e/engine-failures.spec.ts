/**
 * The simulator's engine when things go wrong: a sample-rate change while a live input is still opening, and a
 * computer that can't make an audio engine at the new rate. Chromium's fake capture device stands in for an
 * audio interface.
 */
import { expect, test, type Page } from '@playwright/test';
import { buildInputGainOutput, downloadText, pickSource } from './helpers.ts';

test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

/** Save the patch and open it again at `rate` (the sample rate is a patch setting). */
async function reopenAt(page: Page, rate: number) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  const json = JSON.parse(await downloadText(dl));
  json.patch.globals.sampleRate = rate;
  await page.getByTestId('open-file').setInputFiles({
    name: 'p.fxstudio',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(json)),
  });
}

test('a sample-rate change while the interface is still opening closes that stream too', async ({ page }) => {
  test.setTimeout(60_000);
  // Record every stream; once `__gate` is set, hold each getUserMedia (like a permission question) until
  // the test lets it go.
  await page.addInitScript(() => {
    const w = window as unknown as { __streams: MediaStream[]; __gate: boolean; __waiting: (() => void)[] };
    w.__streams = [];
    w.__gate = false;
    w.__waiting = [];
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      if (w.__gate) await new Promise<void>((r) => w.__waiting.push(r));
      const s = await orig(c);
      w.__streams.push(s);
      return s;
    };
  });
  const openStreams = () =>
    page.evaluate(
      () =>
        (window as unknown as { __streams: MediaStream[] }).__streams.filter((s) =>
          s.getAudioTracks().some((t) => t.readyState === 'live'),
        ).length,
    );
  await buildInputGainOutput(page);
  await pickSource(page, 'live');
  const device = page.getByTestId('live-device');
  await expect(device.locator('option', { hasText: 'Fake Default Audio Input' })).toHaveCount(1);
  await device.selectOption({ label: 'Fake Default Audio Input' });
  await page.getByTestId('live-done').click();
  await expect.poll(openStreams).toBe(0);

  await page.evaluate(() => ((window as unknown as { __gate: boolean }).__gate = true));
  await page.getByTestId('play').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __waiting: unknown[] }).__waiting.length))
    .toBe(1);
  // While the interface is still opening, the patch moves to 44.1 kHz: the old engine is closed.
  await reopenAt(page, 44100);
  await page.waitForTimeout(500);
  // Let every waiting open through (the old engine's, and any the new engine started).
  await page.evaluate(() => {
    const w = window as unknown as { __gate: boolean; __waiting: (() => void)[] };
    w.__gate = false;
    for (const r of w.__waiting.splice(0)) r();
  });
  await page.waitForTimeout(1500);
  // At most the new engine's stream is open: the closed engine's stream was let go.
  const live = await page.evaluate(() =>
    (window as unknown as { __streams: MediaStream[] }).__streams.map((s) =>
      s.getAudioTracks().some((t) => t.readyState === 'live'),
    ),
  );
  console.log(`streams opened: ${live.length}, still open: ${live.filter(Boolean).length}`);
  expect(live[0]).toBe(false);
  expect(live.filter(Boolean).length).toBeLessThanOrEqual(1);
  // An open stream means the pedal is playing (and Stop lets it go); none means it is stopped.
  const playing = (await page.getByTestId('play').textContent())?.includes('Stop');
  console.log(`play button: ${await page.getByTestId('play').textContent()}`);
  expect(playing).toBe(live.some(Boolean));
  if (playing) {
    await page.getByTestId('play').click();
    await expect.poll(openStreams).toBe(0);
  }
});

test('when the computer cannot make an engine at the new rate, Play shows stopped and says why', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // This "computer" can't run audio at 44.1 kHz.
  await page.addInitScript(() => {
    const Orig = window.AudioContext;
    window.AudioContext = class extends Orig {
      constructor(o?: AudioContextOptions) {
        if (o?.sampleRate === 44100) throw new DOMException('44.1 kHz not supported', 'NotSupportedError');
        super(o);
      }
    };
  });
  await buildInputGainOutput(page);
  const play = page.getByTestId('play');

  // Playing: the switch fails, so the patch is shown stopped, with the reason.
  await play.click();
  await expect(play).toHaveText('■ Stop');
  await reopenAt(page, 44100);
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('sim-status')).toContainText("couldn't switch to 44100 Hz");
  await expect(play).toHaveText('▶ Play my pedal');
  // Play again says it can't start, and stays stopped.
  await play.click();
  await expect(page.getByTestId('sim-status')).toContainText("couldn't start sound");
  await expect(play).toHaveText('▶ Play my pedal');

  // Not playing: back to 48 kHz works, then 44.1 kHz fails quietly (no unhandled error) and Play still works
  // once the rate is one the computer can run.
  await reopenAt(page, 48000);
  await play.click();
  await expect(play).toHaveText('■ Stop');
  await play.click();
  await expect(play).toHaveText('▶ Play my pedal');
  await reopenAt(page, 44100);
  await expect(page.getByTestId('sim-status')).toContainText("couldn't switch to 44100 Hz");
  await page.waitForTimeout(300);
  expect(pageErrors).toEqual([]);
});
