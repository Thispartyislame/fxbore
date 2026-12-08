/*
 * openLiveStream (dom.ts): once getUserMedia has handed over a stream, nothing may keep it when a later step
 * fails. Otherwise the operating system keeps the interface captured (the microphone indicator stays on) and
 * every retry opens one more stream. The stream, its tracks and the AudioContext are faked.
 */
import { describe, expect, it } from 'vitest';
import { LiveInputError, openLiveStream, type LiveStreamContext } from '../src/index.ts';

/** A track that records stop() and its listeners. */
class FakeTrack {
  stopped = 0;
  readonly listeners = new Set<() => void>();
  constructor(
    readonly label = 'Line In (Interface)',
    private readonly channelCount = 2,
  ) {}
  stop() {
    this.stopped++;
  }
  getSettings() {
    return { channelCount: this.channelCount };
  }
  addEventListener(_t: string, cb: () => void) {
    this.listeners.add(cb);
  }
  removeEventListener(_t: string, cb: () => void) {
    this.listeners.delete(cb);
  }
}

/** Two tracks, so "every track" is really checked (an audio track plus one more the platform added). */
function fakeStream() {
  const tracks = [new FakeTrack(), new FakeTrack('second')];
  const stream = {
    getTracks: () => [...tracks],
    getAudioTracks: () => [...tracks],
  } as unknown as MediaStream;
  return { stream, tracks };
}

type Step = 'source' | 'splitter' | 'route' | 'setInput';

/** What a browser throws: an Error whose name is the DOMException name. */
function domError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

/**
 * Fake context. `fail` makes one step throw, the way Firefox's NotSupportedError does from
 * createMediaStreamSource when the context's rate differs from the device's.
 */
function fakeContext(fail: Step | null, err: unknown = domError('NotSupportedError', 'rate differs')) {
  const conns = new Set<string>();
  const made: string[] = [];
  const node = (name: string) =>
    ({
      name,
      connect(dest: { name: string }, out?: number, inp?: number) {
        if (fail === 'route' && name === 'merger') throw err;
        if (fail === 'setInput' && name === 'splitter') throw err;
        conns.add(`${name}>${dest.name}:${out ?? 0}:${inp ?? 0}`);
        return dest;
      },
      disconnect(dest?: { name: string }) {
        for (const c of [...conns])
          if (c.startsWith(`${name}>`) && (!dest || c.startsWith(`${name}>${dest.name}:`))) conns.delete(c);
      },
    }) as unknown as AudioNode;
  const ctx = {
    state: 'running' as AudioContextState,
    createMediaStreamSource: () => {
      if (fail === 'source') throw err;
      made.push('src');
      return node('src');
    },
    createChannelSplitter: () => {
      if (fail === 'splitter') throw err;
      made.push('splitter');
      return node('splitter');
    },
    createChannelMerger: () => {
      made.push('merger');
      return node('merger');
    },
  } satisfies LiveStreamContext;
  return { ctx, conns, made, host: node('host') };
}

function media(stream: MediaStream, onOpen?: () => void) {
  let opens = 0;
  return {
    get opens() {
      return opens;
    },
    getUserMedia: async () => {
      opens++;
      onOpen?.();
      return stream;
    },
  };
}

/** The rejection reason (checked to be a LiveInputError by the callers, after the tracks). */
async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

function code(e: unknown): string {
  expect(e).toBeInstanceOf(LiveInputError);
  return (e as LiveInputError).code;
}

describe('openLiveStream releases the device when a step after getUserMedia fails', () => {
  it.each<Step>(['source', 'splitter', 'route', 'setInput'])(
    'a throw in %s stops every track, leaves no connection and maps the error',
    async (step) => {
      const { stream, tracks } = fakeStream();
      const { ctx, conns, host } = fakeContext(step);
      const e = await rejection(openLiveStream(media(stream), ctx, host, 'dev1', 1));
      for (const t of tracks) expect(t.stopped).toBe(1);
      expect([...conns]).toEqual([]);
      for (const t of tracks) expect(t.listeners.size).toBe(0);
      expect(code(e)).toBe('unknown');
      expect((e as Error).message).toContain('rate differs');
    },
  );

  it('keeps the DOMException mapping for a failure after the stream opened (NotReadableError → busy)', async () => {
    const { stream, tracks } = fakeStream();
    const { ctx, host } = fakeContext('source', domError('NotReadableError', 'held'));
    const e = await rejection(openLiveStream(media(stream), ctx, host, 'dev1', 2));
    for (const t of tracks) expect(t.stopped).toBe(1);
    expect(code(e)).toBe('busy');
  });

  it('retrying after failures leaves no stream running (each failed attempt stopped its own)', async () => {
    const all: FakeTrack[] = [];
    for (let i = 0; i < 3; i++) {
      const { stream, tracks } = fakeStream();
      all.push(...tracks);
      const { ctx, host } = fakeContext('source');
      await rejection(openLiveStream(media(stream), ctx, host, 'dev1', 1));
    }
    expect(all.filter((t) => t.stopped === 0)).toEqual([]);
  });

  it('when the context is closed while getUserMedia is pending, the new stream is stopped, not routed', async () => {
    const { stream, tracks } = fakeStream();
    const { ctx, made, host } = fakeContext(null);
    const m = media(stream, () => (ctx.state = 'closed'));
    const e = await rejection(openLiveStream(m, ctx, host, 'dev1', 1));
    for (const t of tracks) expect(t.stopped).toBe(1);
    expect(made).toEqual([]);
    expect(code(e)).toBe('unknown');
  });

  it('a good open routes the stream and close() stops every track once', async () => {
    const { stream, tracks } = fakeStream();
    const { ctx, conns, host } = fakeContext(null);
    const live = await openLiveStream(media(stream), ctx, host, 'dev1', 'stereo');
    expect(live.channels).toBe(2);
    expect(live.label).toBe('Line In (Interface)');
    expect([...conns].sort()).toEqual([
      'merger>host:0:0',
      'splitter>merger:0:0',
      'splitter>merger:1:1',
      'src>splitter:0:0',
    ]);
    for (const t of tracks) expect(t.stopped).toBe(0);
    live.close();
    live.close();
    for (const t of tracks) expect(t.stopped).toBe(1);
    expect([...conns]).toEqual([]);
  });
});
