import { describe, expect, it } from 'vitest';
import type { LessonScript } from '@fxstudio/contracts';
import { CLIPS } from '@fxstudio/audio/clips';
import { blocks } from '../services.ts';
import { usePlayer } from '../store/player.ts';
import { lessonStore } from '../lessons/index.ts';
import { DEFAULT_SOURCE_KEY, SOURCE_OPTIONS, sourceFor } from './sources.ts';
import { demoSourceKey } from './hearIt.ts';

describe('simulator sources', () => {
  it('the default is the built-in guitar riff, and every built-in clip is offered', () => {
    expect(DEFAULT_SOURCE_KEY).toBe('clip:guitar-riff');
    expect(usePlayer.getState().sourceKey).toBe('clip:guitar-riff');
    for (const c of CLIPS) expect(SOURCE_OPTIONS.map((o) => o.key)).toContain(`clip:${c.id}`);
    expect(sourceFor('clip:drum-beat')).toEqual({ kind: 'clip', id: 'drum-beat' });
    expect(sourceFor('test:sine')).toEqual({ kind: 'test', signal: 'sine' });
    expect(sourceFor('clip:nope')).toEqual({ kind: 'clip', id: 'guitar-riff' });
  });

  it("Hear it uses the block's suggested clip if it is built in, else the guitar riff", () => {
    // Today every block suggests "guitar-clean-loop", which is not a built-in clip (A2 follow-up).
    for (const def of blocks.values()) {
      const want = CLIPS.some((c) => c.id === def.docs.hearIt.source)
        ? def.docs.hearIt.source
        : 'guitar-riff';
      expect(demoSourceKey(def)).toBe(`clip:${want}`);
    }
  });

  it("a lesson's play step switches the Simulator to that clip; unknown ids are ignored", () => {
    const script: LessonScript = {
      id: 'play-test',
      unit: 1,
      title: 'Play test',
      markdown: 'x.md',
      steps: [
        { id: 'a', textRef: 'a', actions: [{ kind: 'play', source: 'drum-beat' }], hints: ['', ''] },
        { id: 'b', textRef: 'b', actions: [{ kind: 'play', source: 'no-such-clip' }], hints: ['', ''] },
      ],
    };
    usePlayer.getState().setSourceKey('test:sine');
    lessonStore.getState().start(script, '## a\n\nA\n\n## b\n\nB\n');
    expect(usePlayer.getState().sourceKey).toBe('clip:drum-beat');
    lessonStore.getState().skip();
    expect(usePlayer.getState().sourceKey).toBe('clip:drum-beat');
    lessonStore.getState().exit();
  });
});
