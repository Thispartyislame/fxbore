import { describe, expect, it } from 'vitest';
import type { GoalCheck, LessonScript, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { loadProject, validateEdge } from '@fxstudio/graph';
import { createPatchStore, emptyGraph } from '../store/patchStore.ts';
import { evaluateGoal } from './goals.ts';
import { parseInline, parseParagraphs, parseSections } from './markdown.ts';
import { createLessonStore, PROGRESS_KEY } from './lessonStore.ts';
import { LESSONS, lessonById, lessonMarkdown, lessonPatchText } from './content.ts';

function graph(): PatchGraph {
  const g = emptyGraph();
  const n = (id: string, type: string) => ({
    id,
    type,
    typeVersion: 1,
    position: { x: 0, y: 0 },
    params: {},
  });
  g.nodes.push(
    n('in', 'io.input'),
    n('gain-2', 'util.gain'),
    n('gain-1', 'util.gain'),
    n('out', 'io.output'),
  );
  g.nodes[1]!.params.amount = { kind: 'const', value: -6 };
  g.nodes[2]!.params.amount = {
    kind: 'pot',
    index: 0,
    min: -60,
    max: 0,
    curve: 'log',
    smoothingMs: 10,
    invert: false,
  };
  g.edges.push({ id: 'e1', from: { node: 'in', port: 'l' }, to: { node: 'gain-1', port: 'in' } });
  return g;
}

const env = (over: Partial<Parameters<typeof evaluateGoal>[1]> = {}) => ({
  graph: graph(),
  auditioned: false,
  aliases: {},
  defs: BLOCKS,
  ...over,
});

describe('evaluateGoal', () => {
  it('hasNode binds an alias to the lowest id, and a second alias to a different node', () => {
    const r = evaluateGoal({ kind: 'hasNode', type: 'util.gain', as: 'g' }, env());
    expect(r).toEqual({ ok: true, aliases: { g: 'gain-1' } });
    const r2 = evaluateGoal({ kind: 'hasNode', type: 'util.gain', as: 'h' }, env({ aliases: r.aliases }));
    expect(r2.aliases).toEqual({ g: 'gain-1', h: 'gain-2' });
    expect(evaluateGoal({ kind: 'hasNode', type: 'time.delay' }, env()).ok).toBe(false);
  });

  it('hasEdge resolves aliases and also accepts a param wire binding (ADR-011)', () => {
    const check: GoalCheck = {
      kind: 'hasEdge',
      from: { node: 'in', port: 'l' },
      to: { node: 'g', port: 'in' },
    };
    expect(evaluateGoal(check, env()).ok).toBe(false);
    expect(evaluateGoal(check, env({ aliases: { g: 'gain-1' } })).ok).toBe(true);
    const g = graph();
    g.nodes.push({ id: 'pot', type: 'control.pot', typeVersion: 1, position: { x: 0, y: 0 }, params: {} });
    g.nodes[1]!.params.amount = {
      kind: 'wire',
      from: { node: 'pot', port: 'out' },
      min: -60,
      max: 0,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    };
    const wire: GoalCheck = {
      kind: 'hasEdge',
      from: { node: 'pot', port: 'out' },
      to: { node: 'gain-2', port: 'amount' },
    };
    expect(evaluateGoal(wire, env({ graph: g })).ok).toBe(true);
  });

  it('param checks const values, ranges, equality and defaults', () => {
    const p = (o: object): GoalCheck => ({ kind: 'param', node: 'gain-2', param: 'amount', ...o });
    expect(evaluateGoal(p({ max: -3 }), env()).ok).toBe(true);
    expect(evaluateGoal(p({ min: 0 }), env()).ok).toBe(false);
    expect(evaluateGoal(p({ equals: -6 }), env()).ok).toBe(true);
    // gain-1's amount is bound to a pot: a const param check fails.
    expect(evaluateGoal({ kind: 'param', node: 'gain-1', param: 'amount', max: 100 }, env()).ok).toBe(false);
    // No stored binding: the block default applies (util.gain amount default 0 dB).
    const g = graph();
    delete g.nodes[1]!.params.amount;
    expect(evaluateGoal(p({ equals: 0 }), env({ graph: g })).ok).toBe(true);
  });

  it('binding, auditioned, all/any/not', () => {
    const pot: GoalCheck = { kind: 'binding', node: 'gain-1', param: 'amount', bindingKind: 'pot' };
    expect(evaluateGoal(pot, env()).ok).toBe(true);
    expect(evaluateGoal({ kind: 'auditioned' }, env()).ok).toBe(false);
    expect(evaluateGoal({ kind: 'auditioned' }, env({ auditioned: true })).ok).toBe(true);
    const all: GoalCheck = {
      kind: 'all',
      checks: [
        { kind: 'hasNode', type: 'util.gain', as: 'g' },
        { kind: 'hasEdge', from: { node: 'in', port: 'l' }, to: { node: 'g', port: 'in' } },
      ],
    };
    expect(evaluateGoal(all, env())).toEqual({ ok: true, aliases: { g: 'gain-1' } });
    expect(evaluateGoal({ kind: 'any', checks: [{ kind: 'auditioned' }, pot] }, env()).ok).toBe(true);
    const not = evaluateGoal({ kind: 'not', check: { kind: 'hasNode', type: 'util.gain', as: 'x' } }, env());
    expect(not).toEqual({ ok: false, aliases: {} });
    expect(evaluateGoal({ kind: 'not', check: { kind: 'auditioned' } }, env()).ok).toBe(true);
  });
});

describe('markdown', () => {
  it('splits sections by ## heading and parses inline runs', () => {
    const s = parseSections(
      '# Title\n\nintro\n\n## one\n\nHello **big**\nworld.\n\nSecond *para* `x`.\n## two\nBye',
    );
    expect(Object.keys(s)).toEqual(['one', 'two']);
    expect(parseParagraphs(s.one!)).toEqual([
      [
        { kind: 'text', text: 'Hello ' },
        { kind: 'strong', text: 'big' },
        { kind: 'text', text: ' world.' },
      ],
      [
        { kind: 'text', text: 'Second ' },
        { kind: 'em', text: 'para' },
        { kind: 'text', text: ' ' },
        { kind: 'code', text: 'x' },
        { kind: 'text', text: '.' },
      ],
    ]);
    expect(parseInline('plain')).toEqual([{ kind: 'text', text: 'plain' }]);
  });
});

describe('lesson content', () => {
  it('every lesson has its markdown, every textRef exists, and every patch it names is bundled', () => {
    expect(LESSONS.length).toBeGreaterThan(0);
    for (const l of LESSONS) {
      const md = lessonMarkdown(l.markdown);
      expect(md, l.markdown).toBeDefined();
      const sections = parseSections(md!);
      for (const s of l.steps) expect(sections[s.textRef], `${l.id}/${s.textRef}`).toBeDefined();
      const patches = [
        l.startPatch,
        ...l.steps.flatMap((s) => [
          s.solution?.patch,
          ...s.actions.map((a) => (a.kind === 'loadPatch' ? a.patch : undefined)),
        ]),
      ].filter((p): p is string => !!p);
      for (const p of patches) expect(lessonPatchText(p), p).toBeDefined();
    }
  });
});

function setupEngine(storage = new Map<string, string>(), isPlaying?: () => boolean) {
  const patch = createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });
  const lessons = createLessonStore({
    patch,
    defs: BLOCKS,
    patchText: lessonPatchText,
    parsePatch: (t) => loadProject(t).patch,
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) },
    ...(isPlaying ? { isPlaying } : {}),
  });
  return { patch, lessons, L: () => lessons.getState(), storage };
}

describe('lesson engine on u1-l1', () => {
  const script = lessonById('u1-l1-signal-path')!;
  const md = lessonMarkdown(script.markdown)!;

  it('runs the lesson: start patch, highlight, goals, solutions, progress', () => {
    const { patch, L, storage } = setupEngine();
    L().start(script, md);
    expect(L().problems).toEqual([]);
    expect(patch.getState().graph.edges.map((e) => e.id)).toEqual(['in-out']);
    expect(L().highlight).toBe('transport.play');
    expect(L().goalMet).toBe(false);
    L().next(); // gated
    expect(L().stepIndex).toBe(0);
    L().markAuditioned();
    expect(L().goalMet).toBe(true);
    L().next();
    expect(L().stepIndex).toBe(1);
    expect(L().highlight).toBe('node:in');
    L().next();
    L().next();
    expect(script.steps[L().stepIndex]!.id).toBe('cut-wire');
    expect(L().goalMet).toBe(false);
    patch.getState().removeElements([], ['in-out']);
    expect(L().goalMet).toBe(true);
    L().next();
    expect(L().goalMet).toBe(false);
    patch.getState().connect({ node: 'in', port: 'l' }, { node: 'out', port: 'l' });
    expect(L().goalMet).toBe(true);
    L().next();
    L().next();
    expect(L().finished).toBe(true);
    expect(JSON.parse(storage.get(PROGRESS_KEY)!)).toEqual({ 'u1-l1-signal-path': { step: 5, done: true } });
  });

  it('lesson 1: deleting the Output block does not pass "cut the wire"; a new Output can be wired up', () => {
    const { patch, L } = setupEngine();
    L().start(script, md, { atStep: 3 }); // cut-wire
    patch.getState().removeElements(['out']); // clicked the big block instead of the thin wire
    expect(L().goalMet).toBe(false);
    const o = patch.getState().addNode('io.output', { x: 400, y: 0 });
    expect(o).not.toBe('out');
    expect(L().goalMet).toBe(true); // no wire from Input to the Output now on the canvas
    L().next();
    expect(script.steps[L().stepIndex]!.id).toBe('reconnect');
    expect(L().goalMet).toBe(false);
    patch.getState().connect({ node: 'in', port: 'l' }, { node: o, port: 'l' });
    expect(L().goalMet).toBe(true);
  });

  it('hint ladder, show me, reset to step and skip', () => {
    const { patch, L } = setupEngine();
    L().start(script, md, { atStep: 3 }); // cut-wire
    expect(patch.getState().graph.edges).toHaveLength(1);
    expect(L().hintLevel).toBe(0);
    L().hint();
    L().hint();
    L().hint(); // capped at 2 until "show me"
    expect(L().hintLevel).toBe(2);
    L().showMe();
    expect(L().hintLevel).toBe(3);
    expect(patch.getState().graph.edges).toHaveLength(0);
    expect(L().goalMet).toBe(true);
    L().resetStep();
    expect(patch.getState().graph.edges).toHaveLength(1);
    expect(L().goalMet).toBe(false);
    L().skip();
    expect(script.steps[L().stepIndex]!.id).toBe('reconnect');
  });

  it('sound already playing when a lesson starts counts as auditioned (Play shows Stop)', () => {
    let playing = true;
    const { L } = setupEngine(new Map(), () => playing);
    L().start(script, md);
    expect(script.steps[0]!.goal).toEqual({ kind: 'auditioned' });
    expect(L().auditioned).toBe(true);
    expect(L().goalMet).toBe(true);

    // Not playing at the start: the "press Play" goal waits...
    playing = false;
    L().start(script, md);
    expect(L().auditioned).toBe(false);
    expect(L().goalMet).toBe(false);
    // ...and a later step entered while playing counts too.
    playing = true;
    L().skip();
    expect(L().auditioned).toBe(true);
  });

  it('reports a missing patch instead of guessing', () => {
    const { L } = setupEngine();
    const broken: LessonScript = { ...script, startPatch: 'patches/nope.fxstudio' };
    L().start(broken, md);
    expect(L().problems[0]).toMatch(/patches\/nope\.fxstudio/);
  });

  it('solution.addNodes adds nodes with the given ids at the ghost position', () => {
    const { patch, L } = setupEngine();
    const s: LessonScript = {
      id: 't',
      unit: 1,
      title: 't',
      markdown: 't.md',
      steps: [
        {
          id: 'a',
          textRef: 'a',
          actions: [{ kind: 'ghostBlock', type: 'util.gain', position: { x: 160, y: 32 } }],
          goal: { kind: 'hasNode', type: 'util.gain', as: 'g' },
          hints: ['x', 'y'],
          solution: { addNodes: [{ id: 'gain', type: 'util.gain' }] },
        },
      ],
    };
    L().start(s, '## a\ntext');
    expect(L().ghost).toEqual({ type: 'util.gain', position: { x: 160, y: 32 }, baseCount: 0 });
    L().showMe();
    expect(patch.getState().graph.nodes[0]).toMatchObject({ id: 'gain', position: { x: 160, y: 32 } });
    expect(L().aliases).toEqual({ g: 'gain' });
  });
});
