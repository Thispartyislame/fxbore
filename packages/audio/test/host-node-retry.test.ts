/*
 * The engine creates its AudioWorklet host node once and keeps it. A failed attempt must not be kept: the
 * next call tries again (the cause, e.g. a worklet module that did not load, may be gone by then). Calls made
 * while an attempt is still running share it, so two nodes are never made.
 */
import { describe, expect, it } from 'vitest';
import { PASSTHROUGH_FACTORY, createAudioEngineWithPlatform } from '../src/index.ts';
import { FakePlatform, controls, image } from './fakes.ts';

function setup() {
  const platform = new FakePlatform(48000, [PASSTHROUGH_FACTORY]);
  const engine = createAudioEngineWithPlatform(platform, PASSTHROUGH_FACTORY);
  return { platform, engine };
}

/** Let pending promise callbacks run. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe('host node creation (engine)', () => {
  it('fails once, then the next call tries again and succeeds', async () => {
    const { platform, engine } = setup();
    platform.createErrors = [new Error('worklet module failed to load')];
    await expect(engine.start()).rejects.toThrow('worklet module failed to load');
    expect(engine.running).toBe(false);
    await engine.start();
    expect(engine.running).toBe(true);
    expect(platform.connected).toBe(true);
    expect(platform.createCalls).toBe(2);
    // Messages from the recovered node reach the engine: the worklet's reply resolves load().
    await engine.load(image());
  });

  it('recovers after several failures in a row', async () => {
    const { platform, engine } = setup();
    platform.createErrors = [new Error('one'), new Error('two')];
    await expect(engine.load(image())).rejects.toThrow('one');
    await expect(engine.load(image())).rejects.toThrow('two');
    await engine.load(image());
    expect(platform.createCalls).toBe(3);
  });

  it('two calls made while one attempt is running share it', async () => {
    const { platform, engine } = setup();
    platform.holdCreate = true;
    const a = engine.start();
    const b = engine.load(image());
    await settle();
    expect(platform.createCalls).toBe(1);
    platform.releaseCreate();
    await Promise.all([a, b]);
    expect(platform.createCalls).toBe(1);
  });

  it('calls that share a failing attempt all see that failure; the next call tries again', async () => {
    const { platform, engine } = setup();
    platform.holdCreate = true;
    platform.createErrors = [new Error('boom')];
    const a = engine.start();
    const b = engine.load(image());
    await settle();
    platform.releaseCreate();
    await expect(a).rejects.toThrow('boom');
    await expect(b).rejects.toThrow('boom');
    expect(platform.createCalls).toBe(1);
    platform.holdCreate = false;
    await engine.start();
    expect(platform.createCalls).toBe(2);
  });

  it('a node that was made is kept', async () => {
    const { platform, engine } = setup();
    await engine.start();
    await engine.load(image());
    await engine.stop();
    await engine.setSource({ kind: 'test', signal: 'sine' });
    expect(platform.createCalls).toBe(1);
  });

  it('setControls and setMonitor during failed attempts leave no unhandled rejection', async () => {
    const { platform, engine } = setup();
    platform.createErrors = [new Error('boom')];
    engine.setControls(controls());
    engine.setMonitor('dry');
    await settle();
    // Vitest fails the run on an unhandled rejection, so reaching this point is part of the check.
    expect(platform.createCalls).toBe(1);
    await engine.start();
    expect(engine.running).toBe(true);
    expect(platform.createCalls).toBe(2);
  });
});
