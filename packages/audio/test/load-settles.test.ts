/*
 * load() waits for the worklet's reply. It must always settle:
 * - an error the worklet posts with no request id (the processor could not start, e.g. an unknown factory id
 *   in register.ts) rejects every pending load, and every later one, with a plain error;
 * - a worklet that never replies rejects after LOAD_TIMEOUT_MS instead of hanging the app forever.
 * Timers are faked, so nothing here waits in real time; a hang shows up as "still pending", not a timeout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOAD_TIMEOUT_MS, PASSTHROUGH_FACTORY, createAudioEngineWithPlatform } from '../src/index.ts';
import { FakePlatform, image } from './fakes.ts';

/** The message register.ts posts when no emulator matches the factory id (pinned in register.test.ts). */
const NO_EMULATOR = { type: 'error', message: 'No emulator registered as "nope"' } as const;

function setup() {
  const platform = new FakePlatform(48000, [PASSTHROUGH_FACTORY]);
  const engine = createAudioEngineWithPlatform(platform, PASSTHROUGH_FACTORY);
  return { platform, engine };
}

/** Track a promise's outcome without awaiting it (and without leaving its rejection unhandled). */
function watch(p: Promise<unknown>) {
  const s: { state: 'pending' | 'resolved' | 'rejected'; error?: Error } = { state: 'pending' };
  p.then(
    () => (s.state = 'resolved'),
    (e: Error) => {
      s.state = 'rejected';
      s.error = e;
    },
  );
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('load() always settles', () => {
  it('an error with no id rejects the pending load with a plain error', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    const a = watch(engine.load(image()));
    await vi.advanceTimersByTimeAsync(0);
    expect(a.state).toBe('pending');
    platform.fromWorklet(NO_EMULATOR);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.state).toBe('rejected');
    expect(a.error?.message).toBe(
      'The simulator could not start, so the program was not loaded (No emulator registered as "nope").',
    );
  });

  it('an error with no id rejects every pending load', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    const a = watch(engine.load(image('a')));
    const b = watch(engine.load(image('b')));
    await vi.advanceTimersByTimeAsync(0);
    platform.fromWorklet(NO_EMULATOR);
    await vi.advanceTimersByTimeAsync(0);
    expect([a.state, b.state]).toEqual(['rejected', 'rejected']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a load made after that error rejects at once, without waiting for the timeout', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    await engine.start(); // makes the node
    platform.fromWorklet(NO_EMULATOR); // arrives before any load is pending
    const a = watch(engine.load(image()));
    await vi.advanceTimersByTimeAsync(0);
    expect(a.state).toBe('rejected');
    expect(a.error?.message).toContain('No emulator registered as "nope"');
  });

  it('an error with an id still rejects only that load', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    const a = watch(engine.load(image('a')));
    const b = watch(engine.load(image('b')));
    await vi.advanceTimersByTimeAsync(0);
    platform.fromWorklet({ type: 'error', id: 1, message: 'bad image' });
    platform.fromWorklet({ type: 'loaded', id: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(a.state).toBe('rejected');
    expect(a.error?.message).toBe('bad image');
    expect(b.state).toBe('resolved');
  });

  it('a worklet that never replies: load rejects after LOAD_TIMEOUT_MS, not before', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    const a = watch(engine.load(image()));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
    expect(a.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(a.state).toBe('rejected');
    expect(a.error?.message).toBe(
      `The simulator did not answer within ${LOAD_TIMEOUT_MS / 1000} seconds, so the program may not be loaded. Try again.`,
    );
  });

  it('a late reply after the timeout is ignored, and the next load still works', async () => {
    const { platform, engine } = setup();
    platform.dropLoads = true;
    const a = watch(engine.load(image()));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    expect(a.state).toBe('rejected');
    platform.fromWorklet({ type: 'loaded', id: 1 });
    platform.dropLoads = false;
    await expect(engine.load(image())).resolves.toBeUndefined();
  });

  it('a load that is answered leaves no timer behind', async () => {
    const { engine } = setup();
    await engine.load(image());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the timeout is generous for slow machines', () => {
    expect(LOAD_TIMEOUT_MS).toBe(15_000);
  });
});
