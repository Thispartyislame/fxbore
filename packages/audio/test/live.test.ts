/*
 * Live guitar input (ADR-018): routing, trim, input meter, device switching, latency, device listing and
 * error mapping. Web Audio and getUserMedia are faked; dom.ts's own glue is exercised by the headless
 * Chromium check (docs/LIVE-GUITAR.md, "How this was tested").
 */
import { describe, expect, it } from 'vitest';
import type { Meter } from '@fxstudio/contracts';
import {
  CLIP_THRESHOLD,
  EmulatorHost,
  LiveInputError,
  PASSTHROUGH_FACTORY,
  PassthroughEmulator,
  createAudioEngineWithPlatform,
  listAudioInputs,
  liveConstraints,
  routeFor,
  routeLiveInput,
  toLiveInputError,
  type FromWorklet,
} from '../src/index.ts';
import { FakePlatform } from './fakes.ts';

const SR = 48000;
const db = (g: number) => 20 * Math.log10(g);

function setup() {
  const platform = new FakePlatform(SR, [PASSTHROUGH_FACTORY]);
  const engine = createAudioEngineWithPlatform(platform, PASSTHROUGH_FACTORY, { reportHz: 375 });
  return { platform, engine };
}

/** A two-channel interface stream: input 1 is a constant 0.5, input 2 a constant 0.1. */
function twoInputs(frames = 1024): Float32Array[] {
  return [new Float32Array(frames).fill(0.5), new Float32Array(frames).fill(0.1)];
}

describe('routeFor (which device channel feeds In L / In R)', () => {
  it('input 1 or 2 feeds that one channel to both pedal inputs; stereo maps 1→L, 2→R', () => {
    expect(routeFor(1, 2)).toEqual([0, 0]);
    expect(routeFor(2, 2)).toEqual([1, 1]);
    expect(routeFor('stereo', 2)).toEqual([0, 1]);
    expect(routeFor(2, null)).toEqual([1, 1]);
  });

  it('a mono device always feeds its one channel to both (input 2 would be silence)', () => {
    expect(routeFor(1, 1)).toEqual([0, 0]);
    expect(routeFor(2, 1)).toEqual([0, 0]);
    expect(routeFor('stereo', 1)).toEqual([0, 0]);
  });
});

describe('routeLiveInput (Web Audio graph)', () => {
  type Conn = [string, string, number | undefined, number | undefined];
  function fakeGraph() {
    const conns: Conn[] = [];
    const node = (name: string) =>
      ({
        name,
        connect(dest: { name: string }, out?: number, inp?: number) {
          conns.push([name, dest.name, out, inp]);
          return dest;
        },
        disconnect(dest?: { name: string }) {
          for (let i = conns.length - 1; i >= 0; i--)
            if (conns[i]![0] === name && (!dest || conns[i]![1] === dest.name)) conns.splice(i, 1);
        },
      }) as unknown as AudioNode & { name: string };
    const ctx = {
      createChannelSplitter: (n: number) => {
        expect(n).toBe(2);
        return node('splitter');
      },
      createChannelMerger: (n: number) => {
        expect(n).toBe(2);
        return node('merger');
      },
    };
    return { conns, ctx, src: node('src'), host: node('host') };
  }

  it('wires src → splitter → merger → host and re-routes without touching the source', () => {
    const g = fakeGraph();
    const r = routeLiveInput(g.ctx, g.src, g.host, 2);
    r.setInput(2);
    expect(g.conns).toEqual([
      ['src', 'splitter', undefined, undefined],
      ['merger', 'host', undefined, undefined],
      ['splitter', 'merger', 1, 0],
      ['splitter', 'merger', 1, 1],
    ]);
    r.setInput('stereo');
    expect(g.conns.filter((c) => c[0] === 'splitter')).toEqual([
      ['splitter', 'merger', 0, 0],
      ['splitter', 'merger', 1, 1],
    ]);
    r.disconnect();
    expect(g.conns).toEqual([]);
  });

  it('reports the device channel count (null when the platform does not say)', () => {
    const g = fakeGraph();
    expect(routeLiveInput(g.ctx, g.src, g.host, 1).channels).toBe(1);
    expect(routeLiveInput(g.ctx, g.src, g.host, undefined).channels).toBeNull();
  });
});

describe('EmulatorHost live input', () => {
  function host() {
    const msgs: FromWorklet[] = [];
    const h = new EmulatorHost(new PassthroughEmulator(SR), (m) => msgs.push(m), { reportHz: SR / 128 });
    h.handle({ type: 'source', source: { kind: 'input' } });
    h.handle({ type: 'run', running: true });
    return { h, msgs };
  }
  const block = (v: number) => new Float32Array(128).fill(v);
  const out = () => [new Float32Array(128), new Float32Array(128)] as const;

  it('applies the trim with a ramp over one block, then holds it', () => {
    const { h } = host();
    h.handle({ type: 'inputGain', gain: 0.25 });
    const [l1, r1] = out();
    h.process(block(0.5), block(0.5), l1, r1, 128);
    expect(l1[0]).toBeGreaterThan(0.125);
    expect(l1[127]).toBeCloseTo(0.125, 6);
    const [l2] = out();
    h.process(block(0.5), block(0.5), l2, out()[1], 128);
    expect(l2.every((v) => Math.abs(v - 0.125) < 1e-7)).toBe(true);
  });

  it('meters the trimmed input before the emulator, and only for the live source', () => {
    const { h, msgs } = host();
    h.handle({ type: 'inputGain', gain: 0.5 });
    h.process(block(0.5), block(0.5), ...out(), 128); // ramp block
    msgs.length = 0;
    h.process(block(0.5), block(0.5), ...out(), 128);
    const m = msgs.find((x) => x.type === 'inputMeter');
    expect(m?.type === 'inputMeter' && m.meter.peakDb[0]).toBeCloseTo(db(0.25), 4);
    expect(m?.type === 'inputMeter' && m.meter.clipped).toBe(false);

    h.handle({ type: 'source', source: { kind: 'test', signal: 'sine', params: {} } });
    msgs.length = 0;
    h.process(undefined, undefined, ...out(), 128);
    expect(msgs.some((x) => x.type === 'inputMeter')).toBe(false);
  });

  it('flags clipping at the interface even when the trim brings the level down', () => {
    const { h, msgs } = host();
    h.handle({ type: 'inputGain', gain: 0.1 });
    h.process(block(0), block(0), ...out(), 128); // ramp block
    msgs.length = 0;
    expect(0.99).toBeGreaterThan(CLIP_THRESHOLD); // −0.09 dBFS, above the −0.5 dBFS clip line
    h.process(block(0.99), block(0), ...out(), 128);
    const m = msgs.find((x) => x.type === 'inputMeter') as Extract<FromWorklet, { type: 'inputMeter' }>;
    expect(m.meter.peakDb[0]).toBeLessThan(-15);
    expect(m.meter.clipped).toBe(true);
  });

  it('treats a non-finite or negative gain as unity', () => {
    const { h } = host();
    h.handle({ type: 'inputGain', gain: Number.NaN });
    const [l] = out();
    h.process(block(0.5), block(0.5), l, out()[1], 128);
    expect(l[127]).toBe(0.5);
  });
});

describe('AudioEngine live source', () => {
  it('input 1, 2 and stereo reach the emulator as asked', async () => {
    const { platform, engine } = setup();
    platform.liveInput = twoInputs();
    await engine.setSource({ kind: 'live', deviceId: 'dev1', input: 2 });
    await engine.start();
    let [l, r] = platform.render(1);
    expect([l[0], r[0]].map((v) => v!.toFixed(2))).toEqual(['0.10', '0.10']);
    await engine.setSource({ kind: 'live', deviceId: 'dev1', input: 'stereo' });
    [l, r] = platform.render(1);
    expect([l[0], r[0]].map((v) => v!.toFixed(2))).toEqual(['0.50', '0.10']);
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    [l, r] = platform.render(1);
    expect([l[0], r[0]].map((v) => v!.toFixed(2))).toEqual(['0.50', '0.50']);
    // Re-routing the same device never reopened it.
    expect(platform.streams).toHaveLength(1);
  });

  it('a mono device feeds both inputs whatever was asked, and says so', async () => {
    const { platform, engine } = setup();
    platform.liveInput = [new Float32Array(256).fill(0.3)];
    await engine.setSource({ kind: 'live', deviceId: 'dev1', input: 2 });
    await engine.start();
    const [l, r] = platform.render(1);
    expect([l[0], r[0]].map((v) => v!.toFixed(2))).toEqual(['0.30', '0.30']);
    expect(engine.liveInputInfo()).toMatchObject({ channels: 1, monoDevice: true, input: 2 });
  });

  it('gainDb trims before the emulator: −12 dB in → output and input meter 12 dB lower', async () => {
    const { platform, engine } = setup();
    platform.liveInput = twoInputs(128 * 8);
    const inMeters: Meter[] = [];
    const outMeters: Meter[] = [];
    engine.onInputMeter((m) => inMeters.push(m));
    engine.onMeter((m) => outMeters.push(m));
    await engine.setSource({ kind: 'live', deviceId: 'dev1', gainDb: -12 });
    await engine.start();
    platform.render(8);
    const last = inMeters.at(-1)!;
    expect(last.peakDb[0]).toBeCloseTo(db(0.5) - 12, 3);
    expect(outMeters.at(-1)!.peakDb[0]).toBeCloseTo(db(0.5) - 12, 3);
    expect(engine.liveInputInfo()?.gainDb).toBe(-12);
  });

  it('clamps the trim and ignores non-finite values', async () => {
    const { platform, engine } = setup();
    platform.liveInput = twoInputs();
    await engine.setSource({ kind: 'live', deviceId: 'dev1', gainDb: 99 });
    expect(engine.liveInputInfo()?.gainDb).toBe(24);
    await engine.setSource({ kind: 'live', deviceId: 'dev1', gainDb: Number.NaN });
    expect(engine.liveInputInfo()?.gainDb).toBe(0);
    expect(platform.posted.filter((m) => m.type === 'inputGain').at(-1)).toEqual({
      type: 'inputGain',
      gain: 1,
    });
  });

  it('switching device while playing closes the old stream first', async () => {
    const { platform, engine } = setup();
    platform.devices.push({ deviceId: 'dev2', label: 'Other' });
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    await engine.start();
    await engine.setSource({ kind: 'live', deviceId: 'dev2' });
    expect(platform.streams.map((s) => [s.deviceId, s.closed])).toEqual([
      ['dev1', true],
      ['dev2', false],
    ]);
    expect(engine.liveInputInfo()?.label).toBe('Other');
    await engine.setSource({ kind: 'clip', id: 'guitar-note' });
    expect(platform.streams.every((s) => s.closed)).toBe(true);
    expect(engine.liveInputInfo()).toBeNull();
    expect(engine.running).toBe(true);
  });

  it('overlapping setSource calls run in order and leave exactly one stream open', async () => {
    const { platform, engine } = setup();
    platform.devices.push({ deviceId: 'dev2', label: 'Other' });
    platform.holdOpen = true;
    const a = engine.setSource({ kind: 'live', deviceId: 'dev1' });
    const b = engine.setSource({ kind: 'live', deviceId: 'dev2' });
    const c = engine.setSource({ kind: 'test', signal: 'sine' });
    for (let i = 0; i < 10; i++) {
      platform.releaseOpen();
      await Promise.resolve();
      await new Promise((res) => setTimeout(res, 0));
    }
    await Promise.all([a, b, c]);
    expect(platform.streams.map((s) => [s.deviceId, s.closed])).toEqual([
      ['dev1', true],
      ['dev2', true],
    ]);
    expect(platform.posted.filter((m) => m.type === 'source').at(-1)).toMatchObject({
      source: { kind: 'test', signal: 'sine' },
    });
  });

  it('a failed open leaves silence and no stream, and the next call still works', async () => {
    const { platform, engine } = setup();
    platform.liveInput = twoInputs();
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    platform.openError = new LiveInputError('busy', 'in use');
    platform.devices.push({ deviceId: 'dev2', label: 'Other' });
    await expect(engine.setSource({ kind: 'live', deviceId: 'dev2' })).rejects.toMatchObject({
      code: 'busy',
    });
    expect(platform.streams.every((s) => s.closed)).toBe(true);
    expect(engine.liveInputInfo()).toBeNull();
    await engine.start();
    expect(platform.render(1)[0].every((v) => v === 0)).toBe(true);
    await engine.setSource({ kind: 'test', signal: 'sine' });
    expect(platform.render(4)[0].some((v) => v !== 0)).toBe(true);
  });

  it('reports a lost stream (interface unplugged) only for the current one', async () => {
    const { platform, engine } = setup();
    let lost = 0;
    engine.onLiveInputLost(() => lost++);
    platform.devices.push({ deviceId: 'dev2', label: 'Other' });
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    await engine.setSource({ kind: 'live', deviceId: 'dev2' });
    platform.streams[0]!.end();
    expect(lost).toBe(0);
    platform.streams[1]!.end();
    expect(lost).toBe(1);
  });

  it('latencyMs: output = base + output latency; input from the track; null when nothing is known', async () => {
    const { platform, engine } = setup();
    expect(engine.latencyMs()).toEqual({ input: null, output: 30 });
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    expect(engine.latencyMs()).toEqual({ input: 10, output: 30 });
    platform.latency = { baseSec: 0.005333, outputSec: null };
    platform.liveLatencySec = null;
    expect(engine.latencyMs()).toEqual({ input: null, output: 5.3 });
    platform.latency = { baseSec: null, outputSec: null };
    expect(engine.latencyMs()).toBeNull();
  });

  it('listInputs passes through the platform list', async () => {
    const { engine } = setup();
    expect(await engine.listInputs()).toEqual([{ deviceId: 'dev1', label: 'Line In (Interface)' }]);
  });
});

describe('listAudioInputs (label permission dance)', () => {
  function fakeMedia(opts: { deny?: boolean } = {}) {
    let granted = false;
    let asked = 0;
    let stopped = 0;
    const media = {
      async enumerateDevices() {
        const all = [
          { kind: 'audioinput', deviceId: 'a', label: 'Line In (Revelator IO 24)' },
          { kind: 'audiooutput', deviceId: 'o', label: 'Speakers' },
          { kind: 'audioinput', deviceId: 'b', label: 'Microphone (Webcam)' },
        ];
        // Chromium before permission: one placeholder per kind, empty id and label.
        return granted
          ? all
          : [
              { kind: 'audioinput', deviceId: '', label: '' },
              { kind: 'audiooutput', deviceId: '', label: '' },
            ];
      },
      async getUserMedia() {
        asked++;
        if (opts.deny) throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
        granted = true;
        return { getTracks: () => [{ stop: () => void stopped++ }] };
      },
    } as unknown as MediaDevices;
    return { media, stats: () => ({ asked, stopped }) };
  }

  it('asks once when labels are hidden, stops that stream, and returns labelled inputs only', async () => {
    const f = fakeMedia();
    expect(await listAudioInputs(f.media)).toEqual([
      { deviceId: 'a', label: 'Line In (Revelator IO 24)' },
      { deviceId: 'b', label: 'Microphone (Webcam)' },
    ]);
    expect(f.stats()).toEqual({ asked: 1, stopped: 1 });
    await listAudioInputs(f.media);
    expect(f.stats().asked).toBe(1); // labels visible now: no second prompt
  });

  it('a refusal becomes a permission-denied error in plain words', async () => {
    const f = fakeMedia({ deny: true });
    await expect(listAudioInputs(f.media)).rejects.toMatchObject({
      name: 'LiveInputError',
      code: 'permission-denied',
    });
  });
});

describe('getUserMedia error mapping and constraints', () => {
  it.each([
    ['NotAllowedError', 'permission-denied'],
    ['SecurityError', 'permission-denied'],
    ['NotFoundError', 'not-found'],
    ['OverconstrainedError', 'not-found'],
    ['NotReadableError', 'busy'],
    ['AbortError', 'busy'],
    ['TypeError', 'unknown'],
  ])('%s → %s', (name, code) => {
    const e = toLiveInputError(Object.assign(new Error('x'), { name }));
    expect(e.code).toBe(code);
    expect(e.message).not.toMatch(/Error/);
  });

  it('turns every voice-processing feature off and asks for two channels', () => {
    expect(liveConstraints('abc')).toEqual({
      deviceId: { exact: 'abc' },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
    });
    expect(liveConstraints('').deviceId).toBeUndefined();
  });
});
