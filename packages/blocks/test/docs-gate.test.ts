import { describe, expect, it } from 'vitest';
import type { BlockDef } from '@fxstudio/contracts';
import { CLIPS } from '@fxstudio/audio/clips';
import { BLOCKS } from '../src/index.ts';

/** Built-in clip ids from A4 (`CLIPS`, @fxstudio/audio/clips: the root also exports DOM-only code): the only sounds "Hear it" can play. */
const CLIP_IDS = CLIPS.map((c) => c.id);

/**
 * Brief §5 gate 7: a block without complete docs can't merge.
 * This test fails if any doc field is missing or too short, tryThis isn't 2-3 items, a param lacks docs,
 * related blocks don't exist, or the text names a brand.
 */

const MIN = {
  oneLiner: 15,
  realWorld: 60,
  tryThis: 25,
  concept: 80,
  mistake: 20,
  paramField: 10,
};

// Content rule: no brand names (brief §4.6). Extend as needed.
const BANNED = [
  /gooeycore/i,
  /experimental noize/i,
  /\bboss\b/i,
  /ibanez/i,
  /electro-?harmonix/i,
  /strymon/i,
  /\bmxr\b/i,
  /fender/i,
  /marshall/i,
  /\bvox\b/i,
  /line ?6/i,
  /tc electronic/i,
  /eventide/i,
  /dunlop/i,
];

function texts(def: BlockDef): string[] {
  const d = def.docs;
  return [
    d.oneLiner,
    d.realWorld,
    ...d.tryThis,
    d.underTheHood.concept,
    d.underTheHood.diagram ?? '',
    ...d.commonMistakes,
    ...def.params.flatMap((p) => Object.values(p.docs)),
  ];
}

describe('docs gate (brief §5.7)', () => {
  it('has blocks to check', () => {
    expect(BLOCKS.size).toBeGreaterThan(0);
  });

  for (const def of BLOCKS.values()) {
    describe(def.type, () => {
      const d = def.docs;

      it('has a oneLiner, realWorld and underTheHood concept', () => {
        expect(d.oneLiner.trim().length).toBeGreaterThanOrEqual(MIN.oneLiner);
        expect(d.realWorld.trim().length).toBeGreaterThanOrEqual(MIN.realWorld);
        expect(d.underTheHood.concept.trim().length).toBeGreaterThanOrEqual(MIN.concept);
      });

      it('has a hearIt demo on a real built-in clip, whose overrides are real params', () => {
        expect(CLIP_IDS).toContain(d.hearIt.source);
        for (const [key, v] of Object.entries(d.hearIt.params ?? {})) {
          const p = def.params.find((x) => x.id === key);
          expect(p, `hearIt param ${key}`).toBeDefined();
          if (p?.kind === 'number') {
            expect(typeof v, key).toBe('number');
            expect(v as number, key).toBeGreaterThanOrEqual(p.min!);
            expect(v as number, key).toBeLessThanOrEqual(p.max!);
          }
          if (p?.kind === 'enum')
            expect(
              p.options?.map((o) => o.value),
              key,
            ).toContain(v);
          if (p?.kind === 'bool') expect(typeof v, key).toBe('boolean');
        }
      });

      it('has 2-3 tryThis experiments', () => {
        expect(d.tryThis.length).toBeGreaterThanOrEqual(2);
        expect(d.tryThis.length).toBeLessThanOrEqual(3);
        for (const t of d.tryThis) expect(t.trim().length).toBeGreaterThanOrEqual(MIN.tryThis);
      });

      it('has common mistakes', () => {
        expect(d.commonMistakes.length).toBeGreaterThanOrEqual(1);
        for (const m of d.commonMistakes) expect(m.trim().length).toBeGreaterThanOrEqual(MIN.mistake);
      });

      it('has related blocks that exist, and related lessons', () => {
        expect(d.related.blocks.length + d.related.lessons.length).toBeGreaterThan(0);
        for (const b of d.related.blocks) {
          expect(BLOCKS.has(b), `related block ${b}`).toBe(true);
          expect(b).not.toBe(def.type);
        }
      });

      it('documents every param', () => {
        for (const p of def.params) {
          for (const field of ['what', 'low', 'mid', 'high', 'sensibleRange'] as const) {
            expect(p.docs[field].trim().length, `${p.id}.${field}`).toBeGreaterThanOrEqual(MIN.paramField);
          }
        }
      });

      it('names no brands', () => {
        for (const t of texts(def)) for (const re of BANNED) expect(t, `${re}`).not.toMatch(re);
      });
    });
  }
});
