/**
 * Live guitar (ADR-018), through the UI only. Chromium's fake capture device plays a WAV written here, standing
 * in for an audio interface: input 1 a 1 kHz tone at −6 dBFS, input 2 a 440 Hz tone at −20 dBFS (as A4's
 * packages/audio/scripts/live-input-check.mjs). Every level is read from what the app shows (data attributes
 * on its meters); the page's own code is only observed (which streams are open), never called. The two
 * exceptions are said where they happen: a stubbed getUserMedia that refuses (permission denied) and an
 * `ended` event on the track (the interface being unplugged).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { buildInputGainOutput, downloadText, openApp, peaksOver, pickSource, setNumber } from './helpers.ts';

/** 16-bit stereo PCM WAV, 4 s at 48 kHz: left 1 kHz at −6 dBFS, right 440 Hz at −20 dBFS. */
function writeWav(): string {
  const sr = 48000;
  const n = sr * 4;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  const tone = (f: number, db: number, i: number) =>
    Math.round(10 ** (db / 20) * Math.sin((2 * Math.PI * f * i) / sr) * 32767);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(tone(1000, -6, i), 44 + i * 4);
    buf.writeInt16LE(tone(440, -20, i), 46 + i * 4);
  }
  const file = join(mkdtempSync(join(tmpdir(), 'fxstudio-live-e2e-')), 'tone-stereo.wav');
  writeFileSync(file, buf);
  return file;
}

test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${writeWav()}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
});

/** Record (not change) every stream the app opens, to check which are still open. */
async function recordStreams(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __streams: MediaStream[] };
    w.__streams = [];
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await orig(c);
      w.__streams.push(s);
      return s;
    };
  });
}
const openStreams = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __streams: MediaStream[] }).__streams.filter((s) =>
        s.getAudioTracks().some((t) => t.readyState === 'live'),
      ).length,
  );

/** Loudest value of a meter attribute over `ms` (every report is caught). */
const maxOver = async (loc: Locator, attr: string, ms = 1200) =>
  Math.max(...(await peaksOver(loc, ms, attr)));

/**
 * After a level drop, wait until the meter has come down to `target` (a slow machine can still be on its way
 * from the louder level), then measure the loudest value over the usual window. A wrong level still fails.
 */
async function levelAt(loc: Locator, attr: string, target: number, ms = 1200) {
  await expect
    .poll(async () => Number(await loc.getAttribute(attr)), { timeout: 8000 })
    .toBeLessThanOrEqual(target + 0.5);
  return maxOver(loc, attr, ms);
}

async function settle(page: Page) {
  // A source or trim change reaches the meter within a block; wait past the ramp and a few reports.
  await page.waitForTimeout(500);
}

async function pickLiveDevice(page: Page) {
  await pickSource(page, 'live');
  const panel = page.getByTestId('live-panel');
  await expect(panel).toBeVisible();
  const device = page.getByTestId('live-device');
  await expect(device.locator('option', { hasText: 'Fake Default Audio Input' })).toHaveCount(1);
  await device.selectOption({ label: 'Fake Default Audio Input' });
}

test('live guitar: device, inputs 1/2/both, trim, Gain −12 dB, clip light, back to a clip, stop', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await recordStreams(page);
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', 0);

  await pickLiveDevice(page);
  const notice = page.getByTestId('live-headphones');
  await expect(notice).toHaveText('Use headphones: speakers can feed back into the guitar input.');
  // Picking a device doesn't open it: only Play does.
  expect(await openStreams(page)).toBe(0);
  await expect(page.getByTestId('live-latency')).toHaveText('Delay: shown while playing');

  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('■ Stop');
  await settle(page);
  expect(await openStreams(page)).toBe(1);
  const meter = page.getByTestId('live-meter');
  const out = page.getByTestId('out-meter');

  // Input 1 (default): −6 dBFS on both of the pedal's inputs, and through Gain 0 dB to the output.
  await expect(page.getByTestId('live-input-1')).toBeChecked();
  const in1 = [await maxOver(meter, 'data-peak-l'), await maxOver(meter, 'data-peak-r')];
  const out1 = await maxOver(out, 'data-peak-db');
  console.log(`input 1: meter L ${in1[0]} R ${in1[1]}, output ${out1}`);
  expect(Math.abs(in1[0]! + 6)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(in1[1]! + 6)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(out1 + 6)).toBeLessThanOrEqual(0.5);
  await expect(page.getByTestId('live-meter-num')).toHaveText('−6.0 dB');
  await expect(page.getByTestId('live-latency')).toHaveText(/^Delay: about \d+ ms/);
  console.log('latency:', await page.getByTestId('live-latency').textContent());

  // Input 2: −20 dBFS on both.
  await page.getByText('Input 2', { exact: true }).click();
  await settle(page);
  const in2 = [await levelAt(meter, 'data-peak-l', -20), await levelAt(meter, 'data-peak-r', -20)];
  console.log(`input 2: meter L ${in2[0]} R ${in2[1]}`);
  expect(Math.abs(in2[0]! + 20)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(in2[1]! + 20)).toBeLessThanOrEqual(0.5);

  // Both (stereo): input 1 → left, input 2 → right, shown as two bars.
  await page.getByText('Both (stereo)', { exact: true }).click();
  await settle(page);
  await expect(meter.getByRole('meter')).toHaveCount(2);
  const inS = [await maxOver(meter, 'data-peak-l'), await maxOver(meter, 'data-peak-r')];
  console.log(`stereo: meter L ${inS[0]} R ${inS[1]}`);
  expect(Math.abs(inS[0]! + 6)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inS[1]! + 20)).toBeLessThanOrEqual(0.5);
  // Re-routing kept the same stream open.
  expect(await openStreams(page)).toBe(1);

  // Trim −6 dB (with the slider): the meter drops by 6 dB.
  await page.getByText('Input 1', { exact: true }).click();
  await page.getByTestId('live-trim').fill('-6');
  await expect(page.getByTestId('live-trim-num')).toHaveValue('-6');
  await settle(page);
  const inT = await levelAt(meter, 'data-peak-l', -12);
  console.log(`trim −6 dB: meter L ${inT}`);
  expect(Math.abs(inT + 12)).toBeLessThanOrEqual(0.5);
  await setNumber(page, 'Level trim value in dB', 0);
  await settle(page);

  // A Gain −12 dB patch: the output drops by 12 dB; the input meter (before the chip) doesn't move.
  // The panel covers part of the canvas: fold it ("Done") to edit the patch, then open it again.
  const base = await maxOver(out, 'data-peak-db');
  await page.getByTestId('live-done').click();
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -12);
  await page.getByTestId('live-open').click();
  await page.waitForTimeout(800);
  const outG = await levelAt(out, 'data-peak-db', base - 12);
  const inG = await maxOver(meter, 'data-peak-l');
  console.log(`Gain −12 dB: output ${base} → ${outG} (change ${outG - base}), input meter ${inG}`);
  expect(Math.abs(outG - base + 12)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inG + 6)).toBeLessThanOrEqual(0.5);

  // Clip light: +12 dB trim pushes −6 dBFS to +6 dBFS. It stays lit after the level comes back down.
  const clip = page.getByTestId('live-clip');
  await expect(clip).toHaveAttribute('data-latched', 'false');
  await setNumber(page, 'Level trim value in dB', 12);
  await expect(clip).toHaveAttribute('data-latched', 'true');
  await setNumber(page, 'Level trim value in dB', 0);
  await page.waitForTimeout(1000);
  await expect(meter).toHaveAttribute('data-clipped', 'false'); // the level is fine again…
  await expect(clip).toHaveAttribute('data-latched', 'true');
  await clip.click();
  await expect(clip).toHaveAttribute('data-latched', 'false');
  await page.waitForTimeout(600);
  await expect(clip).toHaveAttribute('data-latched', 'false');

  // "Done" folds the panel; the headphones notice stays in view.
  await page.getByTestId('live-done').click();
  await expect(page.getByTestId('live-panel')).toHaveCount(0);
  await expect(page.getByTestId('live-strip')).toBeVisible();
  await expect(notice).toBeVisible();
  await page.getByTestId('live-open').click();
  await expect(page.getByTestId('live-panel')).toBeVisible();
  await expect(notice).toBeVisible();

  // Back to a clip while playing: the interface is let go and the clip plays.
  await pickSource(page, 'clip:guitar-riff');
  await expect(page.getByTestId('live-panel')).toHaveCount(0);
  await expect(page.getByTestId('live-headphones')).toHaveCount(0);
  await expect.poll(() => openStreams(page)).toBe(0);
  expect(await maxOver(out, 'data-peak-db', 4300)).toBeGreaterThan(-40);
  await expect(page.getByTestId('play')).toHaveText('■ Stop');

  // Live again while playing (the device is remembered), then Stop closes the stream.
  await pickSource(page, 'live');
  await expect.poll(() => openStreams(page)).toBe(1);
  await settle(page);
  expect(Math.abs((await maxOver(meter, 'data-peak-l')) + 6)).toBeLessThanOrEqual(0.5);
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');
  await expect.poll(() => openStreams(page)).toBe(0);
  await expect(page.getByTestId('live-zone-hint')).toHaveText(
    'Press ▶ Play my pedal to see your guitar’s level.',
  );
});

test('live guitar: the choice is remembered, and nothing opens until Play', async ({ page }) => {
  await recordStreams(page);
  await openApp(page);
  await pickLiveDevice(page);
  await page.getByText('Input 2', { exact: true }).click();
  await setNumber(page, 'Level trim value in dB', -3.5);
  const saved = await page.evaluate(() => localStorage.getItem('fxstudio.liveInput'));
  expect(JSON.parse(saved!)).toMatchObject({ label: 'Fake Default Audio Input', input: 2, gainDb: -3.5 });

  await page.reload();
  await expect(page.getByTestId('play')).toBeVisible();
  await page.waitForTimeout(500);
  // Start-up opens nothing; "What goes in" starts on a recording.
  expect(await openStreams(page)).toBe(0);
  await expect(page.getByTestId('source')).not.toHaveValue('live');
  await pickSource(page, 'live');
  await expect(page.getByTestId('live-device')).toHaveValue(/.+/);
  await expect(page.getByTestId('live-device').locator('option:checked')).toHaveText(
    'Fake Default Audio Input',
  );
  await expect(page.getByTestId('live-input-2')).toBeChecked();
  await expect(page.getByTestId('live-trim-num')).toHaveValue('-3.5');
  expect(await openStreams(page)).toBe(0);
});

test('live guitar: typing a negative trim key by key gives that trim, never its positive', async ({
  page,
}) => {
  await openApp(page);
  await pickLiveDevice(page);
  const num = page.getByTestId('live-trim-num');
  const savedDb = async () =>
    JSON.parse((await page.evaluate(() => localStorage.getItem('fxstudio.liveInput')))!).gainDb;
  const typeTrim = async (keys: string) => {
    await num.click();
    await num.press('ControlOrMeta+a');
    await num.pressSequentially(keys);
    await num.press('Enter');
  };
  // Over 0 dB, "-6" used to become +6 dB (the "-" alone emptied the box and the old 0 came back).
  await typeTrim('-6');
  await expect(num).toHaveValue('-6');
  expect(await savedDb()).toBe(-6);
  await expect(page.getByTestId('live-trim')).toHaveValue('-6');
  // Over 3 dB it used to become +24 dB (36 clamped).
  await typeTrim('3');
  expect(await savedDb()).toBe(3);
  await typeTrim('-6');
  await expect(num).toHaveValue('-6');
  expect(await savedDb()).toBe(-6);
  // Out of range is clamped; nonsense puts the last value back.
  await typeTrim('99');
  await expect(num).toHaveValue('24');
  await typeTrim('-');
  await num.blur();
  await expect(num).toHaveValue('24');
  expect(await savedDb()).toBe(24);
});

test('live guitar: Play with no interface picked shows the picker and a next step', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => localStorage.removeItem('fxstudio.liveInput'));
  await pickSource(page, 'live');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');
  await expect(page.getByTestId('live-error')).toContainText('No audio interface is picked yet.');
  await expect(page.getByTestId('live-error')).toContainText('Pick your interface in the list above.');
});

test('live guitar: an unplugged interface says so, and Look again brings it back', async ({ page }) => {
  await recordStreams(page);
  await buildInputGainOutput(page);
  await pickLiveDevice(page);
  await page.getByTestId('play').click();
  await settle(page);
  expect(await openStreams(page)).toBe(1);
  // Stand-in for pulling the USB cable: the browser fires `ended` on the track (a fake device can't be unplugged).
  await page.evaluate(() => {
    const s = (window as unknown as { __streams: MediaStream[] }).__streams.at(-1)!;
    s.getAudioTracks()[0]!.dispatchEvent(new Event('ended'));
  });
  await expect(page.getByTestId('live-error')).toHaveText(
    'Your interface was disconnected. Plug it in and pick it again (press Look again first).',
  );
  await expect.poll(() => openStreams(page)).toBe(0);
  await page.getByTestId('live-look-again').click();
  await expect(page.getByTestId('live-error')).toHaveCount(0);
  await expect.poll(() => openStreams(page)).toBe(1);
  await settle(page);
  expect(Math.abs((await maxOver(page.getByTestId('live-meter'), 'data-peak-l')) + 6)).toBeLessThanOrEqual(
    0.5,
  );
});

test('live guitar: a new sample rate reopens the interface once; a block preview lets it go', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await recordStreams(page);
  await buildInputGainOutput(page);
  await pickLiveDevice(page);
  await page.getByTestId('play').click();
  await settle(page);
  expect(await openStreams(page)).toBe(1);

  // Open the same patch at 44.1 kHz while playing: a new AudioContext, and still exactly one open stream.
  await page.getByTestId('live-done').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  const json = JSON.parse(await downloadText(dl));
  json.patch.globals.sampleRate = 44100;
  await page.getByTestId('open-file').setInputFiles({
    name: 'p.fxstudio',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(json)),
  });
  await page.getByTestId('tab-sim').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-rate', '44100');
  await expect(page.getByTestId('play')).toHaveText('■ Stop');
  await expect.poll(() => openStreams(page)).toBe(1);
  await page.getByTestId('live-open').click();
  await settle(page);
  expect(Math.abs((await maxOver(page.getByTestId('live-meter'), 'data-peak-l')) + 6)).toBeLessThanOrEqual(
    0.5,
  );

  // "Preview this block" takes the simulator: the interface is let go.
  await page.getByTestId('live-done').click();
  await page.getByTestId('node-gain-1').click();
  await page.getByTestId('hear-it-mine').check();
  await page.getByTestId('hear-it-play').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play my pedal');
  await expect.poll(() => openStreams(page)).toBe(0);
});

test('live guitar: Learn mode adds a one-line explanation', async ({ page }) => {
  await openApp(page);
  await pickSource(page, 'live');
  await expect(page.getByTestId('live-learn')).toHaveCount(0);
  await page.getByTestId('learn-toggle').click();
  // The click outside folded the panel to its strip (headphones notice still shown); open it again.
  await expect(page.getByTestId('live-headphones')).toBeVisible();
  await page.getByTestId('live-open').click();
  await expect(page.getByTestId('live-learn')).toHaveText(
    /^Plug your guitar into an audio interface and you hear your own playing through the pedal you built/,
  );
});

test.describe('on Windows', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  });

  test('live guitar: microphone blocked gives the Windows settings path', async ({ page }) => {
    // Stand-in for Windows' privacy switch being off: getUserMedia refuses, as WebView2 does then.
    await page.addInitScript(() => {
      const md = navigator.mediaDevices;
      md.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      // Before access is allowed, browsers list inputs without names.
      md.enumerateDevices = async () =>
        [{ deviceId: '', groupId: '', kind: 'audioinput', label: '' }] as unknown as MediaDeviceInfo[];
    });
    await openApp(page);
    await pickSource(page, 'live');
    const err = page.getByTestId('live-error');
    await expect(err).toHaveAttribute('data-code', 'permission-denied');
    await expect(err).toContainText('Windows blocked the microphone for desktop apps.');
    await expect(err).toContainText(
      "Settings → Privacy & security → Microphone, turn on 'Microphone access' and 'Let desktop apps access your microphone', then press Look again.",
    );
    await expect(page.getByTestId('live-headphones')).toBeVisible();
  });
});

test.describe('screenshot', () => {
  test.use({ deviceScaleFactor: 2, viewport: { width: 1366, height: 768 } });

  /** SCREENSHOT=1 writes docs/screenshot-live.png: the Live guitar panel while a guitar plays at −12 dBFS. */
  test('live guitar panel screenshot', async ({ page }) => {
    test.skip(process.env.SCREENSHOT !== '1', 'set SCREENSHOT=1 to regenerate the screenshot');
    await buildInputGainOutput(page);
    await pickLiveDevice(page);
    await setNumber(page, 'Level trim value in dB', -6);
    await page.getByTestId('play').click();
    await expect(page.getByTestId('live-zone-hint')).toHaveText('Good level.');
    await expect(page.getByTestId('live-latency')).toHaveText(/^Delay: about \d+ ms/);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: 'docs/screenshot-live.png' });
  });
});
