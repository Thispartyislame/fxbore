/*
 * dom.ts loads the worklet module once per AudioContext and keeps it. A failed load (e.g. the dev server was
 * briefly unreachable) must not be kept: the next attempt loads it again. A load that worked is not repeated,
 * even when making the node itself failed after it. The AudioContext and AudioWorkletNode are faked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PASSTHROUGH_FACTORY, createAudioEngine } from '../src/index.ts';

class FakeWorkletNode {
  static made = 0;
  /** Constructor throws with these, one per call, before it starts succeeding. */
  static errors: Error[] = [];
  readonly port = { postMessage: () => {}, onmessage: null as unknown };
  connect() {}
  disconnect() {}
  constructor() {
    const e = FakeWorkletNode.errors.shift();
    if (e) throw e;
    FakeWorkletNode.made++;
  }
}

function fakeContext(addModule: (url: string) => Promise<void>) {
  return {
    sampleRate: 48000,
    state: 'running',
    destination: {},
    audioWorklet: { addModule: vi.fn(addModule) },
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
  };
}

function setup(addModule: (url: string) => Promise<void>) {
  FakeWorkletNode.made = 0;
  FakeWorkletNode.errors = [];
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  const ctx = fakeContext(addModule);
  const engine = createAudioEngine(ctx as unknown as AudioContext, PASSTHROUGH_FACTORY, {
    workletUrl: 'worklet.js',
  });
  return { ctx, engine };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('worklet module load (dom platform)', () => {
  it('fails once, then the next start loads the module again and succeeds', async () => {
    let fail = true;
    const { ctx, engine } = setup(async () => {
      if (fail) {
        fail = false;
        throw new Error('module fetch failed');
      }
    });
    await expect(engine.start()).rejects.toThrow('module fetch failed');
    await engine.start();
    expect(engine.running).toBe(true);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    expect(FakeWorkletNode.made).toBe(1);
  });

  it('a module that loaded is not loaded again when making the node failed after it', async () => {
    const { ctx, engine } = setup(async () => {});
    FakeWorkletNode.errors = [new Error('processor not registered')];
    await expect(engine.start()).rejects.toThrow('processor not registered');
    await engine.start();
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(FakeWorkletNode.made).toBe(1);
  });

  it('calls made while the load is running share it', async () => {
    let release!: () => void;
    const { ctx, engine } = setup(() => new Promise<void>((r) => (release = r)));
    const a = engine.start();
    const b = engine.start();
    await new Promise<void>((r) => setTimeout(r, 0));
    release();
    await Promise.all([a, b]);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(FakeWorkletNode.made).toBe(1);
  });
});
