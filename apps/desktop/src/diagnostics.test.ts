/**
 * Plain-language audit (brief §4.6): every problem the editor can show is provoked here through the real
 * pipeline (validateEdge, lower, compile, assemble), and each message must read as plain words for a beginner.
 * Expert words (register names, number formats, mnemonics) belong in `detail`, one click deeper.
 */
import { describe, expect, it } from 'vitest';
import type { Diagnostic, PatchGraph, PortRef } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { compilePatch, fromAssembler, validateEdge as appValidateEdge } from './services.ts';
import { createPatchStore } from './store/patchStore.ts';
import { GLOSSARY, linkTerms } from './lib/glossary.ts';

const store = () => createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });

/** Words a beginner can't be expected to know, and which the glossary doesn't explain. */
const JARGON =
  /\b(MREGs?|SFRs?|ACC(32|64)?|R\d{1,2}|MR\d+|S\d*\.\d+|IR|opcodes?|operands?|symbols?|sym|CREG|SREG|POT\d|INSCLKs?|undefined|NaN|null|mnemonic|immediate|codegen|lowering|allocat\w*|io\.\w+|util\.\w+|mod\.\w+|time\.\w+|control\.\w+|filter\.\w+|dyn\.\w+)\b/;

function chain(types: string[], wireOut = true) {
  const s = store();
  const st = s.getState;
  const i = st().addNode('io.input', { x: 0, y: 0 });
  let prev: PortRef = { node: i, port: 'l' };
  types.forEach((t, k) => {
    const id = st().addNode(t, { x: 200 * (k + 1), y: 0 });
    const out = BLOCKS.get(t)!.outputs.find((p) => p.type === 'audio');
    if (!out) return; // a control block: just placed on the canvas
    st().connect(prev, { node: id, port: 'in' });
    prev = { node: id, port: out.id };
  });
  if (wireOut) {
    const o = st().addNode('io.output', { x: 9999, y: 0 });
    st().connect(prev, { node: o, port: 'l' });
  }
  return s;
}

function patchNode(
  g: PatchGraph,
  id: string,
  f: (n: PatchGraph['nodes'][number]) => PatchGraph['nodes'][number],
) {
  return { ...g, nodes: g.nodes.map((n) => (n.id === id ? f(n) : n)) };
}

/** Every diagnostic we can provoke, with where it came from. */
function provoke(): Diagnostic[] {
  const out: Diagnostic[] = [];
  const add = (g: PatchGraph) => out.push(...compilePatch(g).diagnostics);
  // Resource limits.
  add(chain(Array(5).fill('mod.tremolo')).getState().graph);
  add(chain(Array(6).fill('time.delay')).getState().graph);
  add(chain(Array(40).fill('filter.svf')).getState().graph);
  add(chain(Array(120).fill('filter.onepole')).getState().graph);
  add(chain(Array(5).fill('mod.chorus')).getState().graph);
  // No output.
  add(chain(['util.gain'], false).getState().graph);
  // Bad settings in a file.
  const g = chain(['util.gain', 'control.pot']).getState().graph;
  add(patchNode(g, 'gain-1', (n) => ({ ...n, params: { amount: { kind: 'const', value: 999 } } })));
  add(
    patchNode(g, 'gain-1', (n) => ({ ...n, params: { ...n.params, leftover: { kind: 'const', value: 1 } } })),
  );
  add(patchNode(g, 'gain-1', (n) => ({ ...n, params: { amount: { kind: 'const', value: 'loud' } } })));
  add(
    patchNode(g, 'pot-1', (n) => ({ ...n, params: { ...n.params, index: { kind: 'const', value: 2.5 } } })),
  );
  add(
    patchNode(g, 'pot-1', (n) => ({
      ...n,
      params: {
        ...n.params,
        index: { kind: 'pot', index: 0, min: 1, max: 6, curve: 'linear', smoothingMs: 0, invert: false },
      },
    })),
  );
  add(
    patchNode(g, 'gain-1', (n) => ({
      ...n,
      params: {
        amount: {
          kind: 'lfo',
          shape: 'square',
          rateHz: 2,
          min: -20,
          max: 6,
          curve: {
            points: [
              [0, 0],
              [1, 1],
            ],
          },
          smoothingMs: 5,
          invert: false,
        },
      },
    })),
  );
  add(
    patchNode(g, 'gain-1', (n) => ({
      ...n,
      params: { amount: { kind: 'tap', min: -20, max: 0, curve: 'linear', smoothingMs: 5, invert: false } },
    })),
  );
  add(patchNode(g, 'gain-1', (n) => ({ ...n, type: 'no.such.block' })));
  add(patchNode(g, 'gain-1', (n) => ({ ...n, typeVersion: 99 })));
  add({ ...g, nodes: [...g.nodes, { ...g.nodes[1]! }] });
  add({
    ...g,
    nodes: g.nodes.map((n) =>
      n.id === 'gain-1'
        ? {
            ...n,
            params: {
              amount: {
                kind: 'wire',
                from: { node: 'gone', port: 'out' },
                min: 0,
                max: 1,
                curve: 'linear',
                smoothingMs: 0,
                invert: false,
              },
            },
          }
        : n,
    ),
  });
  // Wiring refusals.
  const w = chain(['util.gain', 'time.delay', 'control.pot']).getState().graph;
  const tries: Array<[PortRef, PortRef]> = [
    [
      { node: 'gain-1', port: 'out' },
      { node: 'gain-1', port: 'in' },
    ],
    [
      { node: 'input-1', port: 'l' },
      { node: 'gain-1', port: 'in' },
    ],
    [
      { node: 'input-1', port: 'l' },
      { node: 'gain-1', port: 'amount' },
    ],
    [
      { node: 'pot-1', port: 'out' },
      { node: 'delay-1', port: 'in' },
    ],
    [
      { node: 'gain-1', port: 'out' },
      { node: 'nope', port: 'in' },
    ],
    [
      { node: 'gain-1', port: 'nope' },
      { node: 'delay-1', port: 'in' },
    ],
    [
      { node: 'output-1', port: 'l' },
      { node: 'gain-1', port: 'in' },
    ],
  ];
  for (const [f, t] of tries) {
    const d = appValidateEdge(w, f, t);
    if (d) out.push(d);
  }
  // Assembler complaints never reach users in the assembler's words.
  out.push(
    fromAssembler({
      severity: 'error',
      code: 'ASM_X',
      message: 'MULTRI: operand 2 out of range for S1.14',
      detail: 'line 12',
    }),
  );
  return out;
}

describe('every message a user can see is written for a beginner', () => {
  const all = provoke();

  it('provokes a wide set of problems', () => {
    const codes = new Set(all.map((d) => d.code));
    console.log(`audited ${all.length} messages, ${codes.size} codes: ${[...codes].sort().join(', ')}`);
    expect(codes.size).toBeGreaterThanOrEqual(15);
  });

  it.each(provoke().map((d) => [d.code, d] as const))('%s', (_code, d) => {
    expect(d.message.length).toBeGreaterThan(10);
    expect(d.message).toMatch(/^[A-Z"']/);
    expect(d.message).not.toMatch(JARGON);
    // Technical words stay in the detail, which users open on purpose.
    expect(d.detail ?? '').not.toBe('');
  });
});

describe('glossary', () => {
  it('has the terms a beginner meets first', () => {
    const ids = new Set(GLOSSARY.map((t) => t.id));
    for (const id of [
      'lfo',
      'feedback',
      'wet-dry',
      'db',
      'hz',
      'ms',
      'clipping',
      'filter',
      'cutoff',
      'resonance',
      'fixed-point',
      'register',
      'delay-memory',
      'sample-rate',
    ])
      expect(ids.has(id), id).toBe(true);
    expect(GLOSSARY.length).toBeGreaterThanOrEqual(30);
  });

  it('every entry is short, unique and links to a real lesson', async () => {
    const { LESSONS } = await import('./lessons/content.ts').catch(() => ({ LESSONS: null }));
    const seen = new Map<string, string>();
    for (const t of GLOSSARY) {
      expect(t.short.length, t.id).toBeLessThan(260);
      expect(t.short, t.id).not.toMatch(JARGON);
      for (const m of t.match) {
        const k = t.caseSensitive ? m : m.toLowerCase();
        expect(seen.get(k), `"${m}" is matched by both ${seen.get(k)} and ${t.id}`).toBeUndefined();
        seen.set(k, t.id);
      }
      if (t.lesson && LESSONS)
        expect(
          LESSONS.some((l) => l.id === t.lesson),
          t.lesson,
        ).toBe(true);
    }
  });

  it('links whole words once, longest first, respecting case for abbreviations', () => {
    const p = linkTerms(
      'The sample rate sets each sample; an LFO wobbles at 2 Hz, 20 ms apart. Another LFO.',
    );
    const linked = p.filter((x) => typeof x !== 'string');
    expect(linked).toEqual([
      { termId: 'sample-rate', text: 'sample rate' },
      { termId: 'sample', text: 'sample' },
      { termId: 'lfo', text: 'LFO' },
      { termId: 'hz', text: 'Hz' },
      { termId: 'ms', text: 'ms' },
    ]);
    expect(p.map((x) => (typeof x === 'string' ? x : x.text)).join('')).toBe(
      'The sample rate sets each sample; an LFO wobbles at 2 Hz, 20 ms apart. Another LFO.',
    );
    // Not inside words, and "MS"/"hz" in other cases don't match the abbreviations.
    expect(linkTerms('items MS hzz filtering').filter((x) => typeof x !== 'string')).toEqual([]);
    expect(linkTerms('-12 dB and -6 dBFS').filter((x) => typeof x !== 'string')).toEqual([
      { termId: 'db', text: 'dB' },
    ]);
  });
});
