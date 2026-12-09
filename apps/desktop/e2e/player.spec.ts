/**
 * The client test player (ADR-027): `renderPlayerHtml` writes one .html file, opened here from disk (file://)
 * as a client would, with no server. Levels are read from what the page shows (data attributes on its
 * meters); each ear is read through the page's test hook, which exists only with `?test` in the address.
 *
 * Chromium's fake capture device stands in for an audio interface: input 1 plays a 1 kHz tone at −6 dBFS,
 * input 2 a 440 Hz tone at −20 dBFS (as live-guitar.spec.ts).
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PLAYER_PAYLOAD_VERSION, type PlayerPayload } from '@fxstudio/contracts';
import { hexToImage, toolchain } from '@fxstudio/fxcore-core';
import { renderPlayerHtml } from '@fxstudio/player';
import { buildInputGainOutput, downloadText, peaksOver, pickSource, setNumber } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'fxstudio-player-e2e-'));

/** 16-bit PCM WAV at 48 kHz: a sine per channel at the given frequency and peak level. */
function wav(name: string, seconds: number, channels: Array<{ hz: number; db: number }>): string {
  const sr = 48000;
  const n = sr * seconds;
  const ch = channels.length;
  const buf = Buffer.alloc(44 + n * 2 * ch);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2 * ch, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2 * ch, 28);
  buf.writeUInt16LE(2 * ch, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2 * ch, 40);
  for (let i = 0; i < n; i++)
    channels.forEach(({ hz, db }, c) =>
      buf.writeInt16LE(
        Math.round(10 ** (db / 20) * Math.sin((2 * Math.PI * hz * i) / sr) * 32767),
        44 + (i * ch + c) * 2,
      ),
    );
  const file = join(dir, name);
  writeFileSync(file, buf);
  return file;
}

// Fake capture device and autoplay, per browser engine. Chromium (Chrome, Edge): a WAV as the interface.
// Firefox: its built-in fake tone. WebKit has no fake device: the live guitar test is skipped there.
const FAKE_WAV = wav('fake-interface.wav', 4, [
  { hz: 1000, db: -6 },
  { hz: 440, db: -20 },
]);
test.use({
  launchOptions: [
    async ({ browserName }, use) => {
      if (browserName === 'chromium')
        await use({
          args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-audio-capture=${FAKE_WAV}`,
            '--autoplay-policy=no-user-gesture-required',
          ],
        });
      else if (browserName === 'firefox')
        await use({
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
            'media.autoplay.default': 0,
          },
        });
      else await use({});
    },
    { scope: 'worker' },
  ],
});

/**
 * Left output = left input × Pot 1, only while the footswitch is on (ENABLEDB, bit 15 of SWITCH; IS p.42 and
 * the emulator's reading of it). The right output stays silent. Instructions as in packages/blocks codegen.
 */
const POT_PROGRAM = [
  'cpy_cs r0, in0',
  'cpy_cs r1, pot0',
  'multrr r0, r1',
  'cpy_cc r2, acc32',
  'cpy_cs acc32, switch',
  'andi acc32, 0x8000',
  'sls acc32, 16',
  'cpy_cc r3, acc32',
  'multrr r2, r3',
  'cpy_sc out0, acc32',
  '',
].join('\n');

function payloadFor(hex: string, over: Partial<PlayerPayload> = {}): PlayerPayload {
  return {
    playerVersion: PLAYER_PAYLOAD_VERSION,
    title: 'Client test',
    notes: 'Turn Pot 1 and listen.\nThen try the footswitch.',
    exportedAt: '2026-12-09T10:00:00.000Z',
    sampleRate: 48000,
    programHex: hex,
    digest: hexToImage(hex).digest,
    initialControls: {
      pots: [1, 0.5, 0.5, 0.5, 0.5, 0.5],
      switches: [false, false, false, false, false],
      tap: false,
      enabled: true,
    },
    controls: [
      { control: { kind: 'pot', index: 0 }, label: 'Volume' },
      { control: { kind: 'footswitch' }, label: 'Effect on/off' },
    ],
    usesLeds: false,
    ...over,
  };
}

let fileNo = 0;
function writePlayer(p: PlayerPayload): string {
  const file = join(dir, `player-${++fileNo}.html`);
  writeFileSync(file, renderPlayerHtml(p));
  return file;
}

function potPlayer(over: Partial<PlayerPayload> = {}): string {
  const image = toolchain.assemble(POT_PROGRAM).image;
  if (!image) throw new Error('POT_PROGRAM did not assemble');
  return writePlayer(payloadFor(toolchain.toHex(image), over));
}

/** Open the file the way a double-click does (file://), with the test hook on. */
async function openPlayer(page: Page, file: string) {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${pathToFileURL(file).href}?test`);
  await expect(page.getByTestId('play')).toBeEnabled();
  return { requests, problems };
}

/** Loudest reading of the output meter over `ms`. */
const outMax = async (page: Page, ms = 900) =>
  Math.max(...(await peaksOver(page.getByTestId('out-meter'), ms)));

/** Middle reading over `ms` (the current value and every change): robust against one stray report. */
async function outMedian(loc: Locator, ms = 1200): Promise<number> {
  const v = (await peaksOver(loc, ms)).sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)] ?? -Infinity;
}

const ears = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __fxplayer: { earPeaksDb(): [number, number] | null } }).__fxplayer.earPeaksDb(),
  );
async function settledEars(page: Page): Promise<[number, number]> {
  await page.waitForTimeout(500);
  let best: [number, number] = [-Infinity, -Infinity];
  for (let i = 0; i < 5; i++) {
    const e = (await ears(page))!;
    best = [Math.max(best[0], e[0]), Math.max(best[1], e[1])];
    await page.waitForTimeout(120);
  }
  return best;
}

/** When a test fails in the cross-browser run, say what the page itself said and what made it tall. */
test.afterEach(async ({ page }, info) => {
  if (!process.env.PLAYER_BROWSERS || info.status === info.expectedStatus) return;
  const said = await page
    .evaluate(() => {
      const text = (id: string) => document.getElementById(id)?.textContent?.trim() ?? '';
      const tall = Array.from(document.querySelectorAll<HTMLElement>('body *'))
        .filter((el) => el.offsetParent !== null && el.children.length === 0)
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .sort((a, b) => b.r.bottom - a.r.bottom)
        .slice(0, 6)
        .map(
          ({ el, r }) =>
            `${el.tagName.toLowerCase()}#${el.id}.${el.className} y=${Math.round(r.top)}..${Math.round(r.bottom)}`,
        );
      return {
        status: text('status'),
        liveProblem: text('live-problem'),
        unsupported: text('unsupported'),
        scrollHeight: document.documentElement.scrollHeight,
        lowest: tall,
      };
    })
    .catch((e: unknown) => ({ error: String(e) }));
  console.log(`[${info.project.name}] page said:`, JSON.stringify(said, null, 1));
});

/** Play has taken hold. The first start compiles the chip's sound engine: Firefox on a CI Windows machine took
 * over 5 s, so allow 20 and log how long it took. */
async function playing(page: Page) {
  test.skip(
    !!process.env.PLAYER_NO_SOUND_DEVICE && test.info().project.name === 'firefox',
    'this CI machine has no sound device, and Firefox needs one to play (the no-output message is tested instead)',
  );
  const t0 = Date.now();
  await expect(page.getByTestId('play')).toHaveText('■ Stop', { timeout: 20_000 });
  if (process.env.PLAYER_BROWSERS) console.log(`started in ${Date.now() - t0} ms`);
}

async function playSine(page: Page) {
  await page.getByTestId('builtin').selectOption('test:sine');
  await page.getByTestId('play').click();
  await playing(page);
}

test('a Gain patch plays at the level the app measures (within 0.5 dB)', async ({ page, context }) => {
  test.skip(
    !!process.env.PLAYER_BROWSERS,
    'needs the app (dev server); the browsers run covers the player alone',
  );
  // In the app: Input -> Gain (-6 dB) -> Output Left, a steady -12 dBFS tone.
  await buildInputGainOutput(page);
  await page.getByTestId('node-gain-1').click();
  await setNumber(page, 'Amount value in dB', -6);
  await pickSource(page, 'test:sine');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('sim-status')).toHaveAttribute('data-loaded', /.+/);
  await page.waitForTimeout(500);
  const app = await outMedian(page.getByTestId('out-meter'));
  await page.getByTestId('play').click();
  await page.getByTestId('tab-code').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-hex').click()]);
  const hex = await downloadText(dl);
  const sampleRate = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fxstudio: { store: { getState(): { graph: { globals: { sampleRate: number } } } } };
        }
      ).__fxstudio.store.getState().graph.globals.sampleRate,
  );

  const player = await context.newPage();
  const { requests, problems } = await openPlayer(player, writePlayer(payloadFor(hex, { sampleRate })));
  await playSine(player);
  await player.waitForTimeout(500);
  const ours = await outMedian(player.getByTestId('out-meter'));
  console.log(`app ${app} dBFS, player ${ours} dBFS at ${sampleRate} Hz`);
  expect(app).toBeGreaterThan(-19);
  expect(app).toBeLessThan(-17);
  expect(Math.abs(ours - app)).toBeLessThanOrEqual(0.5);
  expect(
    await player.evaluate(() =>
      (window as unknown as { __fxplayer: { sampleRate(): number } }).__fxplayer.sampleRate(),
    ),
  ).toBe(sampleRate);
  // Nothing was fetched but the file itself and the worklet's data: URL.
  expect(requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:'))).toEqual([]);
  expect(problems).toEqual([]);
});

test('pot, footswitch and headphones change what you hear', async ({ page }) => {
  const { requests, problems } = await openPlayer(page, potPlayer());
  await expect(page.getByTestId('title')).toHaveText('Client test');
  await expect(page.getByTestId('notes')).toHaveText('Turn Pot 1 and listen.\nThen try the footswitch.');
  await expect(page.getByTestId('build')).toContainText(/^Build [0-9a-f]{12} · exported /);
  await playSine(page);

  // Pot 1 at 100 %: the tone comes through at its own level (-12 dBFS).
  const full = await outMedian(page.getByTestId('out-meter'));
  expect(full).toBeGreaterThan(-12.5);
  expect(full).toBeLessThan(-11.5);

  // Turn Pot 1 down to 50 % with the keyboard: -6 dB.
  const pot = page.getByTestId('pot-0');
  await pot.focus();
  for (let i = 0; i < 5; i++) await pot.press('PageDown');
  await expect(pot).toHaveAttribute('aria-valuenow', '50');
  await page.waitForTimeout(300);
  const half = await outMedian(page.getByTestId('out-meter'));
  console.log(`pot 100 %: ${full} dBFS, pot 50 %: ${half} dBFS`);
  expect(half - full).toBeGreaterThan(-6.6);
  expect(half - full).toBeLessThan(-5.4);

  // Drag it back up (150 px is the whole travel).
  const box = (await pot.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 120, { steps: 8 });
  await page.mouse.up();
  await expect(pot).toHaveAttribute('aria-valuenow', '100');
  // Scroll down over it: 2 % a notch.
  await pot.hover();
  await page.mouse.wheel(0, 100);
  await expect(pot).toHaveAttribute('aria-valuenow', '98');

  // Footswitch: bypassed -> this program goes silent (it reads the enable input); on again -> back.
  const foot = page.getByTestId('footswitch');
  await expect(foot).toHaveAttribute('aria-checked', 'true');
  await foot.click();
  await expect(foot).toHaveAttribute('aria-checked', 'false');
  await expect(foot).toContainText('Bypassed');
  await page.waitForTimeout(300);
  expect(await outMax(page)).toBeLessThan(-90);
  await foot.click();
  await page.waitForTimeout(300);
  expect(await outMax(page)).toBeGreaterThan(-13);

  // Headphones: the program plays on the left output only.
  const listen = page.getByTestId('listen');
  const stereo = await settledEars(page);
  expect(stereo[0]).toBeGreaterThan(-13);
  expect(stereo[1]).toBeLessThan(-90);
  await listen.selectOption('left');
  const left = await settledEars(page);
  expect(left[0]).toBeGreaterThan(-13);
  expect(Math.abs(left[1] - left[0])).toBeLessThan(1);
  await listen.selectOption('right');
  const right = await settledEars(page);
  expect(right[0]).toBeLessThan(-90);
  expect(right[1]).toBeLessThan(-90);
  console.log('ears stereo', stereo, 'left', left, 'right', right);

  // Stop: silence, and the meter reads nothing.
  await page.getByTestId('play').click();
  await expect(page.getByTestId('play')).toHaveText('▶ Play');
  await expect(page.getByTestId('out-meter')).toHaveAttribute('data-peak-db', '-inf');
  expect(requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:'))).toEqual([]);
  expect(problems).toEqual([]);
});

test('controls show their labels; the others say "not used"; switches and tap respond', async ({ page }) => {
  await openPlayer(
    page,
    potPlayer({
      controls: [
        { control: { kind: 'pot', index: 0 }, label: 'Volume' },
        { control: { kind: 'switch', index: 2 }, label: 'Octave' },
        { control: { kind: 'tap' }, label: 'Echo time' },
      ],
      initialControls: {
        pots: [0.25, 0, 0, 0, 0, 1],
        switches: [false, false, true, false, false],
        tap: false,
        enabled: false,
      },
      usesLeds: true,
    }),
  );
  await expect(page.getByTestId('pot-0')).toHaveAttribute('aria-label', 'Pot 1: Volume');
  await expect(page.getByTestId('pot-0')).toHaveAttribute('aria-valuenow', '25');
  await expect(page.getByTestId('pot-5')).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByTestId('pot-1')).toHaveAttribute('aria-label', 'Pot 2 (not used)');
  await expect(page.locator('.ctl', { has: page.getByTestId('pot-1') })).toContainText('not used');
  await expect(page.getByTestId('switch-2')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('switch-2')).toHaveAttribute('aria-label', 'Switch 3: Octave');
  await expect(page.getByTestId('switch-0')).toHaveAttribute('aria-label', 'Switch 1 (not used)');
  await expect(page.getByTestId('footswitch')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('leds')).toBeVisible();
  await page.getByTestId('switch-0').click();
  await expect(page.getByTestId('switch-0')).toHaveAttribute('aria-pressed', 'true');
  const ctl = () =>
    page.evaluate(
      () => (window as unknown as { __fxplayer: { controls(): { tap: boolean } } }).__fxplayer.controls().tap,
    );
  const tap = page.getByTestId('tap');
  await tap.focus();
  await page.keyboard.down('Space');
  expect(await ctl()).toBe(true);
  await page.keyboard.up('Space');
  expect(await ctl()).toBe(false);
});

test('the lights are hidden when the program does not use them', async ({ page }) => {
  await openPlayer(page, potPlayer({ usesLeds: false }));
  await expect(page.getByTestId('leds')).toBeHidden();
});

test("the client's own audio file plays through the pedal", async ({ page }) => {
  await openPlayer(page, potPlayer());
  await page.getByTestId('tab-file').click();
  await page.getByTestId('file').setInputFiles(wav('own.wav', 2, [{ hz: 500, db: -6 }]));
  await expect(page.getByTestId('file-name')).toContainText('own.wav');
  await page.getByTestId('play').click();
  await playing(page);
  await page.waitForTimeout(400);
  const level = await outMedian(page.getByTestId('out-meter'));
  console.log(`own file at -6 dBFS: ${level} dBFS out`);
  expect(level).toBeGreaterThan(-6.6);
  expect(level).toBeLessThan(-5.4);
});

test('live guitar from an audio interface: pick it, see the level, hear it', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'only Chromium can play a WAV as a fake interface; see the next test',
  );
  await openPlayer(page, potPlayer());
  await page.getByTestId('tab-live').click();
  await expect(page.getByTestId('live-headphones')).toContainText('Use headphones');
  const device = page.getByTestId('live-device');
  await expect(device.locator('option')).not.toHaveCount(1);
  const first = await device.locator('option').nth(1).getAttribute('value');
  await device.selectOption(first!);
  await page.getByTestId('play').click();
  await playing(page);
  const inMeter = page.getByTestId('in-meter');
  await page.waitForTimeout(600);
  const in1 = await outMedian(inMeter);
  const out1 = await outMedian(page.getByTestId('out-meter'));
  console.log(`live input 1: in ${in1} dBFS, out ${out1} dBFS`);
  expect(in1).toBeGreaterThan(-7);
  expect(in1).toBeLessThan(-5);
  expect(Math.abs(out1 - in1)).toBeLessThan(1);

  await page.getByTestId('live-input-2').check();
  await page.waitForTimeout(500);
  const in2 = await outMedian(inMeter);
  console.log(`live input 2: in ${in2} dBFS`);
  expect(in2).toBeGreaterThan(-21);
  expect(in2).toBeLessThan(-19);

  // The level trim: +6 dB.
  await page.getByTestId('live-trim').fill('6');
  await page.waitForTimeout(500);
  const trimmed = await outMedian(inMeter);
  expect(trimmed - in2).toBeGreaterThan(5);
  expect(trimmed - in2).toBeLessThan(7);
  await expect(page.getByTestId('in-hint')).not.toHaveText('');

  // Stop lets go of the interface.
  await page.getByTestId('play').click();
  await expect(inMeter).toHaveAttribute('data-peak-db', '-inf');
});

test('the pedal fits a 1280 x 720 window without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openPlayer(
    page,
    potPlayer({
      title: 'Tap-tempo modulated delay with a tone knob and a three-way mode switch',
      notes:
        'Line one of the notes.\nLine two.\nLine three is longer than the others, to see wrapping.\nLine four.\nLine five.',
      controls: [
        ...[0, 1, 2, 3, 4, 5].map((index) => ({
          control: { kind: 'pot' as const, index },
          label: `A long label for pot ${index + 1}`,
        })),
        ...[0, 1, 2, 3, 4].map((index) => ({
          control: { kind: 'switch' as const, index },
          label: `Switch label ${index + 1}`,
        })),
        { control: { kind: 'tap' }, label: 'Echo time' },
        { control: { kind: 'footswitch' }, label: 'Effect on/off' },
      ],
      usesLeds: true,
    }),
  );
  for (const tab of ['tab-builtin', 'tab-file', 'tab-live']) {
    await page.getByTestId(tab).click();
    const size = await page.evaluate(() => ({
      scroll: document.documentElement.scrollHeight,
      width: document.documentElement.scrollWidth,
      inner: window.innerHeight,
    }));
    expect(size.scroll, tab).toBeLessThanOrEqual(size.inner);
    expect(size.width, tab).toBeLessThanOrEqual(1280);
  }
  const foot = (await page.getByTestId('footswitch').boundingBox())!;
  expect(foot.y + foot.height).toBeLessThanOrEqual(720);
});

test('a blocked audio interface explains itself and the page still fits 1280 x 720', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // As a browser does when the client said no to the microphone prompt.
  await page.addInitScript(() => {
    navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]);
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await openPlayer(page, potPlayer());
  await page.getByTestId('tab-live').click();
  await expect(page.getByTestId('live-problem')).toHaveAttribute('data-code', 'permission-denied');
  await expect(page.getByTestId('live-problem')).toContainText('Privacy');
  await expect(page.getByTestId('in-meter')).toBeHidden();
  const scroll = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(scroll).toBeLessThanOrEqual(720);
});

test('with no sound output, Play explains what to check instead of hanging', async ({ page }) => {
  // As Firefox behaves on a computer with no sound output: starting the output never finishes.
  await page.addInitScript(() => {
    AudioContext.prototype.resume = () => new Promise<void>(() => undefined);
  });
  await openPlayer(page, potPlayer());
  await page.getByTestId('builtin').selectOption('test:sine');
  await page.getByTestId('play').click();
  await expect(page.getByTestId('status')).toContainText('headphones or speakers', { timeout: 15_000 });
  await expect(page.getByTestId('play')).toHaveText('▶ Play');
  await expect(page.getByTestId('play')).toBeEnabled();
});

test('live guitar opens an input in every browser that has a fake one (Firefox too)', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'WebKit has no fake capture device: real Safari is checked by hand');
  await openPlayer(page, potPlayer());
  await page.getByTestId('tab-live').click();
  const device = page.getByTestId('live-device');
  await expect(device.locator('option')).not.toHaveCount(1);
  const first = await device.locator('option').nth(1).getAttribute('value');
  await device.selectOption(first!);
  await page.getByTestId('play').click();
  await playing(page);
  await page.waitForTimeout(800);
  const level = await outMedian(page.getByTestId('in-meter'));
  console.log(`${browserName} live input: ${level} dBFS`);
  expect(level).toBeGreaterThan(-60);
});

/** CI (player-browsers workflow): write a player file for the real-Safari check, which WebDriver opens. */
test('writes a player file for the real-Safari check', async () => {
  test.skip(!process.env.PLAYER_FIXTURE_OUT, 'only when PLAYER_FIXTURE_OUT is set');
  writeFileSync(process.env.PLAYER_FIXTURE_OUT!, readFileSync(potPlayer()));
});
