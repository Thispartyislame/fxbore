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
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  PLAYER_PAYLOAD_VERSION,
  type ControlState,
  type GraphNode,
  type ParamBinding,
  type PatchGraph,
  type PlayerPayload,
  type ProgramImage,
} from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { addNode, connect, createGraph, loadProjectWithInfo, lower } from '@fxstudio/graph';
import { compile, createEmulator, hexToImage, toolchain } from '@fxstudio/fxcore-core';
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

/**
 * A patch built into a program the way the app does it (apps/desktop/src/services.ts compilePatch): lower ->
 * compile -> assemble. Throws on any error, so a test never plays a broken patch.
 */
function compileGraph(g: PatchGraph): ProgramImage {
  const lowered = lower(g, BLOCKS);
  const errs = (ds: readonly { severity: string; message: string }[]) =>
    ds.filter((d) => d.severity === 'error').map((d) => d.message);
  if (errs(lowered.diagnostics).length) throw new Error(errs(lowered.diagnostics).join('; '));
  const c = compile(lowered.ir);
  if (errs(c.diagnostics).length) throw new Error(errs(c.diagnostics).join('; '));
  const text = c.asm.lines.map((l) => l.text).join('\n') + '\n';
  const a = toolchain.assemble(text, { name: g.globals.programName });
  if (!a.image) throw new Error(`did not assemble: ${errs(a.diagnostics).join('; ')}`);
  return a.image;
}

function blockNode(
  type: string,
  id: string,
  params: Record<string, number | string | boolean> = {},
): GraphNode {
  const def = BLOCKS.get(type)!;
  const ps: Record<string, ParamBinding> = {};
  for (const p of def.params)
    ps[p.id] = { kind: 'const', value: (params[p.id] ?? p.default) as number | string | boolean };
  return { id, type, typeVersion: def.version, position: { x: 0, y: 0 }, params: ps };
}

/**
 * Input L -> Mixer Wet; Mixer -> Output Left; a toggle-mode Switch block on Switch 1 drives the Mix (ADR-029).
 * Mix 0 % plays the unwired Dry (silence), 100 % the tone.
 */
function togglePlayer(over: Partial<PlayerPayload> = {}): string {
  let g = createGraph('toggle', 'Toggle');
  for (const n of [
    blockNode('io.input', 'in'),
    blockNode('util.mixer', 'mix'),
    blockNode('io.output', 'out'),
    blockNode('control.switch', 'sw', { index: 1, mode: 'toggle' }),
  ])
    g = addNode(g, n);
  g = connect(g, { node: 'in', port: 'l' }, { node: 'mix', port: 'wet' }, BLOCKS);
  g = connect(g, { node: 'mix', port: 'out' }, { node: 'out', port: 'l' }, BLOCKS);
  g = connect(g, { node: 'sw', port: 'out' }, { node: 'mix', port: 'mix' }, BLOCKS);
  const image = compileGraph(g);
  return writePlayer(
    payloadFor(toolchain.toHex(image), {
      controls: [{ control: { kind: 'switch', index: 0 }, label: 'Sound on/off' }],
      pressSwitches: [0],
      ...over,
    }),
  );
}

const RECIPES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'content', 'recipes');

/** Awkward Teen Phase (content/recipes), built as the app builds it. */
function awkwardImage(): { image: ProgramImage; sampleRate: number } {
  const text = readFileSync(join(RECIPES, 'awkward-teen-phase.fxstudio'), 'utf8');
  const g = loadProjectWithInfo(text, BLOCKS).project.patch;
  return { image: compileGraph(g), sampleRate: g.globals.sampleRate };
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
  // Each press lasts at least 40 ms (so the engine can't miss a fast one): up again soon after.
  await expect.poll(ctl).toBe(false);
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

test('a switch a toggle block reads is a press button: each press turns the sound on or off', async ({
  page,
}) => {
  // The app sent Switch 1 latched on: a press button starts up whatever the file says.
  await openPlayer(
    page,
    togglePlayer({
      initialControls: {
        pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
        switches: [true, false, false, false, false],
        tap: false,
        enabled: true,
      },
    }),
  );
  const s1 = page.getByTestId('switch-0');
  await expect(s1).toHaveAttribute('data-press', 'yes');
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
  await expect(s1).toHaveText('Press');
  await expect(page.locator('.ctl', { has: s1 })).toContainText('Switch 1 · Press');
  await expect(page.locator('.ctl', { has: s1 })).toHaveAttribute('title', /each press turns it on or off/);
  await expect(page.getByTestId('switch-1')).not.toHaveAttribute('data-press');
  await expect(page.getByTestId('switch-1')).toHaveText('Off');
  await playSine(page);
  const level = async () => {
    await page.waitForTimeout(400);
    return outMax(page, 600);
  };
  const start = await level();
  await s1.click();
  const first = await level();
  await s1.click();
  const second = await level();
  await s1.focus();
  await page.keyboard.down('Space');
  await expect(s1).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(s1).toHaveAttribute('aria-pressed', 'false');
  const third = await level();
  console.log(`player toggle: start ${start}, press ${first}, press ${second}, Space ${third} dBFS`);
  expect(start).toBeLessThan(-90);
  expect(first).toBeGreaterThan(-12.5);
  expect(first).toBeLessThan(-11.5);
  expect(second).toBeLessThan(-90);
  expect(third).toBeGreaterThan(-12.5);
});

test('a player file from before press switches still shows every switch as an on/off latch', async ({
  page,
}) => {
  await openPlayer(page, potPlayer());
  for (const i of [0, 1, 2, 3, 4]) {
    await expect(page.getByTestId(`switch-${i}`)).not.toHaveAttribute('data-press');
    await expect(page.getByTestId(`switch-${i}`)).toHaveText('Off');
  }
  // Bad entries are ignored, good ones kept.
  await openPlayer(page, potPlayer({ pressSwitches: [7, -1, 2.5, 3] }));
  await expect(page.getByTestId('switch-3')).toHaveAttribute('data-press', 'yes');
  for (const i of [0, 1, 2, 4])
    await expect(page.getByTestId(`switch-${i}`)).not.toHaveAttribute('data-press');
});

/**
 * Awkward Teen Phase in the player against the same program run offline on the emulator: the
 * player must play what the chip plays. Each phase: change controls, wait 0.8 s, then the output meter's
 * lowest and highest readings over 1.5 s. Offline: the same control changes 2.3 s apart, meter blocks of
 * sampleRate / 30 samples (the engine's), peak of L and R, the first 0.8 s of each phase skipped.
 */
test('Awkward Teen Phase plays in the player as on the emulator, through a sequence of changes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { image, sampleRate } = awkwardImage();
  const start: ControlState = {
    pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
  };
  type Step = { name: string; ui: () => Promise<void>; to: (c: ControlState) => void };
  const click = (id: string) => () => page.getByTestId(id).click();
  const manyChanges = async () => {
    for (const i of [0, 1, 2, 3, 4]) {
      const pot = page.getByTestId(`pot-${i}`);
      await pot.focus();
      for (let k = 0; k < 3; k++) await pot.press('PageDown');
    }
    await page.getByTestId('switch-1').click();
    await page.getByTestId('switch-2').click();
  };
  const steps: Step[] = [
    { name: 'start', ui: async () => undefined, to: () => undefined },
    { name: 'bypassed', ui: click('footswitch'), to: (c) => void (c.enabled = false) },
    { name: 'footswitch on', ui: click('footswitch'), to: (c) => void (c.enabled = true) },
    { name: 'S1 on', ui: click('switch-0'), to: (c) => void (c.switches[0] = true) },
    { name: 'S1 off', ui: click('switch-0'), to: (c) => void (c.switches[0] = false) },
    {
      name: 'pots 1-5 down, S2 and S3 on',
      ui: manyChanges,
      to: (c) => {
        for (const i of [0, 1, 2, 3, 4])
          c.pots[i] = Math.min(1, Math.max(0, Math.max(0, Math.max(0, c.pots[i]! - 0.1) - 0.1) - 0.1));
        c.switches[1] = true;
        c.switches[2] = true;
      },
    },
    { name: 'S1 on again', ui: click('switch-0'), to: (c) => void (c.switches[0] = true) },
    { name: 'S1 off again', ui: click('switch-0'), to: (c) => void (c.switches[0] = false) },
    { name: 'bypassed again', ui: click('footswitch'), to: (c) => void (c.enabled = false) },
  ];

  // Offline, on the emulator.
  const phase = Math.round(2.3 * sampleRate);
  const skip = Math.round(0.8 * sampleRate);
  const block = Math.round(sampleRate / 30);
  const c: ControlState = { ...start, pots: [...start.pots], switches: [...start.switches] };
  const changes = steps.map((st, k) => {
    st.to(c);
    return {
      at: k * phase,
      controls: { ...c, pots: [...c.pots], switches: [...c.switches] } as ControlState,
    };
  });
  const n = steps.length * phase;
  const sine = new Float32Array(n);
  for (let i = 0; i < n; i++) sine[i] = 10 ** (-12 / 20) * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  // As the player does: its first controls are set before the program loads, so the smoothed pots start at
  // the pots (not at 0, as in runProgram) and the pot-driven LFO phases match the player's.
  const e = createEmulator(sampleRate);
  e.setControls(changes[0]!.controls);
  e.load(image);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (const [k, ch] of changes.entries()) {
    const to = changes[k + 1]?.at ?? n;
    e.setControls(ch.controls);
    e.process(
      sine.subarray(ch.at, to),
      sine.subarray(ch.at, to),
      l.subarray(ch.at, to),
      r.subarray(ch.at, to),
      to - ch.at,
    );
  }
  const db = (x: number) => (x > 0 ? Math.max(-120, 20 * Math.log10(x)) : -120);
  const offline = steps.map((_, k) => {
    const vals: number[] = [];
    for (let b = k * phase + skip; b + block <= (k + 1) * phase; b += block) {
      let p = 0;
      for (let i = b; i < b + block; i++) p = Math.max(p, Math.abs(l[i]!), Math.abs(r[i]!));
      vals.push(db(p));
    }
    return { min: Math.min(...vals), max: Math.max(...vals) };
  });

  // In the player.
  await openPlayer(
    page,
    writePlayer(
      payloadFor(toolchain.toHex(image), {
        sampleRate,
        initialControls: start,
        title: 'Awkward Teen Phase',
        controls: [],
      }),
    ),
  );
  await playSine(page);
  const out = page.getByTestId('out-meter');
  const rows: string[] = [];
  for (const [k, st] of steps.entries()) {
    await st.ui();
    await page.waitForTimeout(800);
    const v = (await peaksOver(out, 1500)).map((x) => (Number.isFinite(x) ? x : -120));
    const got = { min: Math.min(...v), max: Math.max(...v) };
    const want = offline[k]!;
    rows.push(
      `${st.name}: player ${got.min.toFixed(1)}/${got.max.toFixed(1)}, emulator ${want.min.toFixed(1)}/${want.max.toFixed(1)} dBFS`,
    );
    expect.soft(Math.abs(got.min - want.min), `${st.name}: lowest reading`).toBeLessThanOrEqual(0.5);
    expect.soft(Math.abs(got.max - want.max), `${st.name}: highest reading`).toBeLessThanOrEqual(0.5);
  }
  console.log(`Awkward Teen Phase, lowest/highest:\n${rows.join('\n')}`);
});

/** CI (player-browsers workflow): write a player file for the real-Safari check, which WebDriver opens. */
test('writes a player file for the real-Safari check', async () => {
  test.skip(!process.env.PLAYER_FIXTURE_OUT, 'only when PLAYER_FIXTURE_OUT is set');
  writeFileSync(process.env.PLAYER_FIXTURE_OUT!, readFileSync(potPlayer()));
});
