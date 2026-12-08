import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dynChainsaw, dynMetal } from '../src/index.ts';
import { ops, run } from './fakeCtx.ts';

/**
 * The two high-gain blocks are styled after well-known pedal types, whose product names are trademarks of
 * other companies. No brand or model name may appear anywhere in their docs or source (brief §4.6).
 */
const MODEL_NAMES = [/\bhm-?\s?2\b/i, /heavy\s?metal\b/i, /metal\s?zone/i, /\bmt-?\s?2\b/i, /\bboss\b/i];

describe.each([dynChainsaw, dynMetal])('$type', (def) => {
  it('names no pedal brand or model, in docs or source', () => {
    const docs = JSON.stringify({ title: def.title, docs: def.docs, params: def.params });
    const dir = new URL(`../src/${def.type.replace('.', '-')}/`, import.meta.url);
    const sources = readdirSync(dir).map((f) => readFileSync(new URL(f, dir), 'utf8'));
    for (const text of [docs, ...sources]) for (const re of MODEL_NAMES) expect(text).not.toMatch(re);
  });

  it('every setting can follow a pot (Steve: all settings wireable)', () => {
    expect(def.params.every((p) => p.bindable)).toBe(true);
  });

  it('needs no LFO and no delay memory, and turns bound settings into gains with EXP2', () => {
    const all = def.params.map((p) => p.id);
    const r = run(def, {}, all);
    expect(r.resources.filter((x) => x.cls !== 'coreReg')).toEqual([]);
    expect(ops(r.lines)).toContain('exp2');
    expect(ops(run(def).lines)).not.toContain('exp2');
  });

  it('leaves out an EQ band set to exactly 0%', () => {
    const flat = Object.fromEntries(
      def.params.filter((p) => p.unit === '%' && p.min === -100).map((p) => [p.id, 0]),
    );
    expect(ops(run(def, flat).lines).length).toBeLessThan(ops(run(def).lines).length);
    expect(run(def, flat).resources.length).toBeLessThan(run(def).resources.length);
  });
});
