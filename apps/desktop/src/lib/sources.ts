/**
 * What can go into the simulator: A4's built-in clips (synthesized guitar, bass, drums) and test signals.
 * A source is identified by a key, `clip:<id>` or `test:<signal>`, so it fits in a <select> and a store.
 */
import type { AudioSource, TestSignal } from '@fxstudio/contracts';
import { CLIPS } from '@fxstudio/audio/clips';

/** Default sound for the simulator, lessons and "Hear it" (A4: "the default sound for most lessons"). */
export const DEFAULT_CLIP = 'guitar-riff';
export const DEFAULT_SOURCE_KEY = `clip:${DEFAULT_CLIP}`;

export interface SourceOption {
  key: string;
  label: string;
  hint: string;
  group: 'Recordings' | 'Test sounds';
}

const TESTS: Array<{ signal: TestSignal; label: string; hint: string }> = [
  {
    signal: 'sine',
    label: 'Steady tone (sine)',
    hint: 'A pure beep. Good for hearing volume and tone changes.',
  },
  {
    signal: 'sweep',
    label: 'Rising tone (sweep)',
    hint: 'Slides from low to high. Good for hearing filters.',
  },
  { signal: 'impulse', label: 'Clicks (impulse)', hint: 'Short clicks. Good for hearing echoes and reverb.' },
  { signal: 'noise', label: 'Hiss (noise)', hint: 'Every pitch at once. Good for hearing filters.' },
  { signal: 'silence', label: 'Silence', hint: 'Nothing in. Anything you hear is made by the effect.' },
];

export const SOURCE_OPTIONS: SourceOption[] = [
  ...CLIPS.map((c) => ({
    key: `clip:${c.id}`,
    label: c.title,
    hint: c.description,
    group: 'Recordings' as const,
  })),
  ...TESTS.map((t) => ({
    key: `test:${t.signal}`,
    label: t.label,
    hint: t.hint,
    group: 'Test sounds' as const,
  })),
];

export const isClip = (id: string) => CLIPS.some((c) => c.id === id);

/** The AudioSource for a key; unknown keys fall back to the default clip. */
export function sourceFor(key: string): AudioSource {
  const [kind, id = ''] = key.split(':');
  if (kind === 'test' && TESTS.some((t) => t.signal === id))
    return { kind: 'test', signal: id as TestSignal };
  if (kind === 'clip' && isClip(id)) return { kind: 'clip', id };
  return { kind: 'clip', id: DEFAULT_CLIP };
}
