#!/usr/bin/env node
/*
 * Live guitar input, end to end in headless Chromium (ADR-018, docs/LIVE-GUITAR.md "How this was tested").
 *
 * Chromium's fake capture device plays a WAV we write (interface input 1: 1 kHz at −6 dBFS, input 2: 440 Hz at
 * −20 dBFS) into the REAL dev app: an Input → Gain → Output patch is built through the editor, compiled,
 * assembled and run on the emulator in the AudioWorklet. The engine is driven through the dev build's module
 * graph (A3's live-input UI doesn't exist yet). Fails (exit 1) if any level is off by more than 0.1 dB or a
 * stream isn't released.
 *
 *   pnpm --filter @fxstudio/desktop exec vite --port 5377 --strictPort   # in another terminal
 *   node packages/audio/scripts/live-input-check.mjs [port]
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '5377';
const appDir = join(dirname(fileURLToPath(import.meta.url)), '../../../apps/desktop');
const { chromium } = createRequire(join(appDir, 'package.json'))('@playwright/test');

/** 16-bit stereo PCM WAV, 4 s at 48 kHz. */
function writeWav() {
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
  const tone = (f, db, i) => Math.round(10 ** (db / 20) * Math.sin((2 * Math.PI * f * i) / sr) * 32767);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(tone(1000, -6, i), 44 + i * 4);
    buf.writeInt16LE(tone(440, -20, i), 46 + i * 4);
  }
  const file = join(mkdtempSync(join(tmpdir(), 'fxstudio-live-')), 'tone-stereo.wav');
  writeFileSync(file, buf);
  return file;
}

const failures = [];
const near = (what, got, want) => {
  const ok = Math.abs(got - want) <= 0.1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${got.toFixed(2)} (want ${want.toFixed(2)})`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${writeWav()}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => {
  // Record every stream the app opens, to check that switching releases the old one.
  window.__streams = [];
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const s = await orig(c);
    window.__streams.push(s);
    return s;
  };
  localStorage.setItem('fxstudio.learnMode', 'experienced');
  localStorage.setItem('fxstudio.startScreen', 'editor');
});
await page.goto(`http://localhost:${port}/`);

const portOf = (node, dir, id) => page.getByTestId(`node-${node}`).getByTestId(`port-${dir}-${id}`);
async function dropBlock(type, x, y) {
  await page
    .getByTestId(`palette-${type}`)
    .dragTo(page.locator('.canvas-wrap'), { targetPosition: { x, y } });
}
async function wire(from, to) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}
async function setGainDb(db) {
  await page.getByTestId('node-gain-1').click();
  const field = page.getByLabel('Amount value in dB');
  await field.fill(String(db));
  await field.press('Enter');
}

await dropBlock('io.input', 120, 120);
await dropBlock('util.gain', 420, 120);
await dropBlock('io.output', 720, 120);
await wire(portOf('input-1', 'out', 'l'), portOf('gain-1', 'in', 'in'));
await wire(portOf('gain-1', 'out', 'out'), portOf('output-1', 'in', 'l'));
await setGainDb(0);
await page.getByTestId('play').click();
await page.waitForTimeout(800);

const inputs = await page.evaluate(async () => {
  const s = await import('/src/services.ts');
  const e = s.currentAudioEngine();
  window.__live = { e, inMeters: [], outMeters: [] };
  e.onInputMeter((m) => window.__live.inMeters.push(m));
  e.onMeter((m) => window.__live.outMeters.push(m));
  return e.listInputs();
});
console.log('listInputs:', inputs.map((d) => d.label).join(' | '));

async function measure(label, src) {
  await page.evaluate(async (src) => {
    await window.__live.e.setSource(src);
    window.__live.inMeters = [];
    window.__live.outMeters = [];
  }, src);
  await page.waitForTimeout(1200);
  const r = await page.evaluate(() => {
    const L = window.__live;
    const settled = (a) => a.slice(Math.floor(a.length / 3));
    const peak = (a, ch) => Math.max(...settled(a).map((m) => m.peakDb[ch]));
    return {
      inPeak: [peak(L.inMeters, 0), peak(L.inMeters, 1)],
      clipped: L.inMeters.some((m) => m.clipped),
      outPeak: peak(L.outMeters, 0),
      info: L.e.liveInputInfo(),
      latency: L.e.latencyMs(),
    };
  });
  console.log(`-- ${label}: channels ${r.info?.channels}, latency ${JSON.stringify(r.latency)}`);
  return r;
}

const dev = inputs[0]?.deviceId ?? '';
let r = await measure('input 1', { kind: 'live', deviceId: dev, input: 1 });
near('input 1: input meter L', r.inPeak[0], -6);
near('input 1: input meter R', r.inPeak[1], -6);
near('input 1: output L', r.outPeak, -6);
const base = r.outPeak;
r = await measure('input 2', { kind: 'live', deviceId: dev, input: 2 });
near('input 2: input meter L', r.inPeak[0], -20);
near('input 2: output L', r.outPeak, -20);
r = await measure('stereo', { kind: 'live', deviceId: dev, input: 'stereo' });
near('stereo: input meter L', r.inPeak[0], -6);
near('stereo: input meter R', r.inPeak[1], -20);
r = await measure('trim −6 dB', { kind: 'live', deviceId: dev, input: 1, gainDb: -6 });
near('trim −6 dB: input meter L', r.inPeak[0], -12);
near('trim −6 dB: output L', r.outPeak, -12);
await setGainDb(-12);
await page.waitForTimeout(800);
r = await measure('Gain block −12 dB', { kind: 'live', deviceId: dev, input: 1 });
near('Gain block −12 dB: input meter L (unchanged)', r.inPeak[0], -6);
near('Gain block −12 dB: output change', r.outPeak - base, -12);
if (r.clipped) failures.push('input meter reported clipping');

const streams = await page.evaluate(
  async (ids) => {
    const e = window.__live.e;
    await e.setSource({ kind: 'clip', id: 'guitar-note' });
    const afterClip = window.__streams.map((s) => s.getAudioTracks()[0].readyState);
    await e.setSource({ kind: 'live', deviceId: ids[1] });
    await e.setSource({ kind: 'live', deviceId: ids[2] ?? ids[0] });
    const afterSwitch = window.__streams.slice(-2).map((s) => s.getAudioTracks()[0].readyState);
    return { afterClip, afterSwitch };
  },
  inputs.map((d) => d.deviceId),
);
console.log('track states after switching to a clip:', streams.afterClip.join(','));
console.log('after switching device while playing (old, new):', streams.afterSwitch.join(','));
if (streams.afterClip.some((s) => s !== 'ended')) failures.push('clip switch left a stream open');
if (streams.afterSwitch.join() !== 'ended,live')
  failures.push('device switch did not release the old stream');

await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nall live-input checks passed');
