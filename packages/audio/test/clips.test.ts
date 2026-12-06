import { describe, expect, it } from 'vitest';
import { CLIP_PEAK, CLIPS, clipHash, clipInfo, noteHz, renderClip } from '../src/clips.ts';
import { createAudioEngineWithPlatform, PASSTHROUGH_FACTORY } from '../src/index.ts';
import { FakePlatform } from './fakes.ts';

/**
 * Pinned output hashes (FNV-1a 32 over the little-endian float32 bytes). If synthesis changes on purpose,
 * update these AND say so in the commit: lessons may depend on how a clip sounds. scripts/clips-engine-check.mjs
 * checks that JavaScriptCore (macOS WKWebView) renders the same bits as Node's V8 (CI, macOS).
 */
const PINNED: Record<string, Record<number, string>> = {
  'guitar-riff': { 44100: '5fdad134:705600', 48000: '4fcc6894:768000' },
  'guitar-chords': { 44100: '623878be:1411200', 48000: '9534fa43:1536000' },
  'guitar-note': { 44100: '337c645f:705600', 48000: 'bcc08690:768000' },
  'bass-note': { 44100: 'f72ed657:705600', 48000: 'eae89665:768000' },
  'drum-beat': { 44100: '82922ad3:352800', 48000: '6aa467fb:384000' },
};

describe('built-in clips', () => {
  it('ids are unique, stable and documented', () => {
    expect(CLIPS.map((c) => c.id)).toEqual([
      'guitar-riff',
      'guitar-chords',
      'guitar-note',
      'bass-note',
      'drum-beat',
    ]);
    for (const c of CLIPS) {
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.description.length).toBeGreaterThan(0);
      expect(clipInfo(c.id)).toBe(c);
    }
  });

  it.each(CLIPS.flatMap((c) => [44100, 48000].map((sr) => [c.id, sr] as const)))(
    '%s at %i Hz matches its pinned hash',
    (id, sr) => {
      const ch = renderClip(id, sr);
      expect(ch).toHaveLength(1);
      expect(ch[0]!.length).toBe(Math.round(clipInfo(id)!.seconds * sr));
      expect(clipHash(ch[0]!)).toBe(PINNED[id]![sr]);
    },
  );

  it('is the same on every call and returns fresh arrays', () => {
    const a = renderClip('guitar-riff', 48000)[0]!;
    const b = renderClip('guitar-riff', 48000)[0]!;
    expect(a).not.toBe(b);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
  });

  it.each(CLIPS.map((c) => c.id))('%s peaks at exactly −6 dBFS with finite samples', (id) => {
    const x = renderClip(id, 48000)[0]!;
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeCloseTo(CLIP_PEAK, 6);
    expect(x.every(Number.isFinite)).toBe(true);
  });

  it('noteHz is equal temperament from A4 = 440 Hz', () => {
    expect(noteHz(69)).toBe(440);
    expect(noteHz(81)).toBeCloseTo(880, 9);
    expect(noteHz(57)).toBeCloseTo(220, 9);
    expect(noteHz(40)).toBeCloseTo(82.40689, 4); // low E string
  });

  it.each([
    ['guitar-note', 57, 2400, 26400],
    ['bass-note', 28, 4800, 52800],
  ] as const)('%s is in tune (MIDI %i, autocorrelation within 2 cents)', (id, midi, from, to) => {
    const sr = 48000;
    const x = renderClip(id, sr)[0]!.subarray(from, to);
    const expected = noteHz(midi);
    // Autocorrelation peak near the expected period, refined by parabolic interpolation.
    const ac = (lag: number) => {
      let s = 0;
      for (let i = 0; i + lag < x.length; i++) s += x[i]! * x[i + lag]!;
      return s;
    };
    const p0 = Math.round(sr / expected);
    let best = p0;
    for (let lag = Math.round(p0 * 0.9); lag <= Math.round(p0 * 1.1); lag++)
      if (ac(lag) > ac(best)) best = lag;
    const [y0, y1, y2] = [ac(best - 1), ac(best), ac(best + 1)];
    const period = best + (0.5 * (y0 - y2)) / (y0 - 2 * y1 + y2);
    const cents = 1200 * Math.log2(sr / period / expected);
    expect(Math.abs(cents)).toBeLessThan(2);
  });

  it('drum-beat hits land on the beat (kick energy at 0 s and 1 s)', () => {
    const sr = 48000;
    const x = renderClip('drum-beat', sr)[0]!;
    const rms = (from: number, n: number) => {
      let s = 0;
      for (let i = from; i < from + n; i++) s += x[i]! * x[i]!;
      return Math.sqrt(s / n);
    };
    const kick0 = rms(0, 2400);
    const kick1 = rms(sr, 2400);
    const between = rms(Math.round(0.6 * sr), 2400);
    expect(kick0).toBeGreaterThan(between * 10);
    expect(kick1).toBeGreaterThan(between * 10);
  });

  it('refuses unknown ids and silly sample rates with a plain message', () => {
    expect(() => renderClip('nope', 48000)).toThrow(/no built-in clip called "nope".*guitar-riff/);
    expect(() => renderClip('guitar-riff', 0)).toThrow(RangeError);
  });
});

describe("setSource({ kind: 'clip' })", () => {
  it('plays the rendered clip through the emulator, looping', async () => {
    const platform = new FakePlatform(48000, [PASSTHROUGH_FACTORY]);
    const engine = createAudioEngineWithPlatform(platform, PASSTHROUGH_FACTORY);
    await engine.setSource({ kind: 'clip', id: 'drum-beat' });
    await engine.start();
    const clip = renderClip('drum-beat', 48000)[0]!;
    const [l, r] = platform.render(clip.length / 128 + 2); // two quanta past the loop point
    expect(l.subarray(0, clip.length)).toEqual(clip);
    expect(r.subarray(0, clip.length)).toEqual(clip); // mono clip on both inputs
    expect(l.subarray(clip.length, clip.length + 256)).toEqual(clip.subarray(0, 256));
  });

  it('rejects an unknown clip id without changing the current source', async () => {
    const platform = new FakePlatform(48000, [PASSTHROUGH_FACTORY]);
    const engine = createAudioEngineWithPlatform(platform, PASSTHROUGH_FACTORY);
    await engine.setSource({ kind: 'test', signal: 'sine' });
    await expect(engine.setSource({ kind: 'clip', id: 'nope' })).rejects.toThrow(/no built-in clip/);
    expect(platform.posted.filter((m) => m.type === 'source')).toHaveLength(1);
  });
});
