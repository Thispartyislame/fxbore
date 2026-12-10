import { describe, expect, it } from 'vitest';
import type { Meter } from '@fxstudio/contracts';
import {
  PASSTHROUGH_FACTORY,
  PassthroughEmulator,
  createAudioEngineWithPlatform,
  type EmulatorFactory,
} from '../src/index.ts';
import { FakePlatform, controls, image } from './fakes.ts';

const SR = 48000;

function setup(factories: EmulatorFactory[] = [PASSTHROUGH_FACTORY]) {
  const platform = new FakePlatform(SR, factories);
  const engine = createAudioEngineWithPlatform(platform, factories[0]!, { reportHz: 375 });
  return { platform, engine };
}

describe('AudioEngine (fake platform)', () => {
  it('creates the host node lazily with the factory id', async () => {
    const { platform, engine } = setup();
    expect(platform.host).toBeNull();
    await engine.load(image());
    expect(platform.options).toMatchObject({ factoryId: 'passthrough', reportHz: 375 });
  });

  it('start/stop: resumes the context, connects output and renders the source', async () => {
    const { platform, engine } = setup();
    await engine.setSource({ kind: 'test', signal: 'sine', freqHz: 1000, levelDb: -6 });
    expect(engine.running).toBe(false);
    await engine.start();
    expect(engine.running).toBe(true);
    expect(platform.connected).toBe(true);
    expect(platform.resumed).toBe(1);
    const [l] = platform.render(4);
    expect(Math.max(...l)).toBeCloseTo(0.5, 2);
    await engine.stop();
    expect(engine.running).toBe(false);
    expect(platform.connected).toBe(false);
    expect(platform.render(1)[0].every((v) => v === 0)).toBe(true);
  });

  it('delivers meters, scope and LED events to subscribers until unsubscribed', async () => {
    const { platform, engine } = setup();
    const meters: Meter[] = [];
    const leds: [boolean, boolean][] = [];
    let scopes = 0;
    const offMeter = engine.onMeter((m) => meters.push(m));
    engine.onScope(() => scopes++);
    engine.onUserOutputs((v) => leds.push(v));
    await engine.setSource({ kind: 'test', signal: 'noise', levelDb: 0 });
    await engine.start();
    platform.render(2); // 256 frames; reports every 128
    expect(meters).toHaveLength(2);
    expect(scopes).toBe(2);
    offMeter();
    platform.render(1);
    expect(meters).toHaveLength(2);
    expect(scopes).toBe(3);

    engine.setControls(controls({ tap: true }));
    await Promise.resolve();
    await Promise.resolve();
    // Start reports the lights as they are (off), then the tap turns Light 1 on.
    expect(leds).toEqual([
      [false, false],
      [true, false],
    ]);
  });

  it('load rejects when the emulator rejects the image', async () => {
    const failing: EmulatorFactory = {
      id: 'failing',
      create: (sr) => {
        const e = new PassthroughEmulator(sr);
        e.load = () => {
          throw new Error('unsupported image');
        };
        return e;
      },
    };
    const { engine } = setup([failing]);
    await expect(engine.load(image())).rejects.toThrow('unsupported image');
  });

  it('file source: decodes a copy and loops it', async () => {
    const { platform, engine } = setup();
    const data = new ArrayBuffer(8);
    await engine.setSource({ kind: 'file', name: 'di.wav', data });
    expect(data.byteLength).toBe(8); // caller's buffer untouched
    await engine.start();
    const [l, r] = platform.render(1, 4);
    expect([...l]).toEqual([0.25, -0.25, 0.5, 0.25]);
    expect([...r]).toEqual([...l]);
  });

  it('live source: opens the device, routes input, and closes it on source change', async () => {
    const { platform, engine } = setup();
    await engine.setSource({ kind: 'live', deviceId: 'dev1' });
    expect(platform.liveOpen).toBe('dev1');
    platform.liveInput = [new Float32Array([0.5, 0.5]), new Float32Array([0.1, 0.1])];
    await engine.start();
    // Default input 1 feeds interface input 1 to both pedal inputs (ADR-018).
    expect([...platform.render(1, 2)[1]].map((v) => Math.round(v * 10))).toEqual([5, 5]);
    await engine.setSource({ kind: 'test', signal: 'silence' });
    expect(platform.liveOpen).toBeNull();
  });

  it('monitor switch reaches the worklet', async () => {
    const { platform, engine } = setup();
    engine.setMonitor('dry');
    await Promise.resolve();
    await Promise.resolve();
    expect(platform.posted).toContainEqual({ type: 'monitor', mode: 'dry' });
  });

  it('the looper source is not available yet (clips: clips.test.ts)', async () => {
    const { engine } = setup();
    await expect(engine.setSource({ kind: 'looper' })).rejects.toThrow(/not available/);
  });
});
