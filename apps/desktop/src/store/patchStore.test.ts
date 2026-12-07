import { describe, expect, it } from 'vitest';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { COALESCE_MS, createPatchStore, emptyGraph, nextNodeId } from './patchStore.ts';

function setup() {
  let t = 0;
  const clock = { advance: (ms: number) => (t += ms) };
  const store = createPatchStore({
    defs: BLOCKS,
    validate: (g, f, to) => validateEdge(g, f, to, BLOCKS),
    now: () => t,
  });
  return { store, s: () => store.getState(), clock };
}

describe('patch store', () => {
  it('adds nodes with readable deterministic ids and default params', () => {
    const { s } = setup();
    const a = s().addNode('util.gain', { x: 0, y: 0 });
    const b = s().addNode('util.gain', { x: 10, y: 0 });
    expect([a, b]).toEqual(['gain-1', 'gain-2']);
    expect(s().graph.nodes[0]!.params.amount).toEqual({ kind: 'const', value: 0 });
    expect(s().selection.nodes).toEqual(['gain-2']);
  });

  it('nextNodeId skips past the highest existing suffix', () => {
    const g = emptyGraph();
    g.nodes.push({ id: 'gain-7', type: 'util.gain', typeVersion: 1, position: { x: 0, y: 0 }, params: {} });
    expect(nextNodeId(g, 'util.gain')).toBe('gain-8');
    expect(nextNodeId(g, 'control.pot')).toBe('pot-1');
  });

  it('undoes and redoes add/connect/delete', () => {
    const { s } = setup();
    const i = s().addNode('io.input', { x: 0, y: 0 });
    const o = s().addNode('io.output', { x: 200, y: 0 });
    expect(s().connect({ node: i, port: 'l' }, { node: o, port: 'l' })).toBeNull();
    expect(s().graph.edges).toHaveLength(1);
    s().removeElements([i]);
    expect(s().graph.nodes).toHaveLength(1);
    expect(s().graph.edges).toHaveLength(0);
    s().undo();
    expect(s().graph.nodes).toHaveLength(2);
    expect(s().graph.edges).toHaveLength(1);
    s().undo();
    expect(s().graph.edges).toHaveLength(0);
    s().redo();
    s().redo();
    expect(s().graph.nodes.map((n) => n.id)).toEqual([o]);
    expect(s().future).toHaveLength(0);
  });

  it('refuses mismatched wires with a beginner reason and records nothing', () => {
    const { s } = setup();
    const pot = s().addNode('control.pot', { x: 0, y: 0 });
    const out = s().addNode('io.output', { x: 0, y: 0 });
    const before = s().past.length;
    const r = s().connect({ node: pot, port: 'out' }, { node: out, port: 'l' });
    expect(r?.code).toBe('WIRE_TYPE_MISMATCH');
    expect(r?.message).toMatch(/control signal can't plug into a sound input/);
    expect(s().past).toHaveLength(before);
  });

  it('refuses a second wire into the same input and cycles', () => {
    const { s } = setup();
    const i = s().addNode('io.input', { x: 0, y: 0 });
    const g1 = s().addNode('util.gain', { x: 0, y: 0 });
    const g2 = s().addNode('util.gain', { x: 0, y: 0 });
    expect(s().connect({ node: i, port: 'l' }, { node: g1, port: 'in' })).toBeNull();
    expect(s().connect({ node: i, port: 'r' }, { node: g1, port: 'in' })?.code).toBe('WIRE_INPUT_TAKEN');
    expect(s().connect({ node: g1, port: 'out' }, { node: g2, port: 'in' })).toBeNull();
    expect(s().connect({ node: g2, port: 'out' }, { node: g1, port: 'in' })?.code).toBe('WIRE_INPUT_TAKEN');
    s().removeElements([], [s().graph.edges[0]!.id]);
    expect(s().connect({ node: g2, port: 'out' }, { node: g1, port: 'in' })?.code).toBe('WIRE_CYCLE');
  });

  it('coalesces rapid edits to the same param into one undo step', () => {
    const { s, clock } = setup();
    const g = s().addNode('util.gain', { x: 0, y: 0 });
    const base = s().past.length;
    s().setParam(g, 'amount', 1);
    clock.advance(100);
    s().setParam(g, 'amount', 2);
    clock.advance(100);
    s().setParam(g, 'amount', 3);
    expect(s().past.length).toBe(base + 1);
    clock.advance(COALESCE_MS + 1);
    s().setParam(g, 'amount', 4);
    expect(s().past.length).toBe(base + 2);
    s().undo();
    expect(s().graph.nodes[0]!.params.amount).toEqual({ kind: 'const', value: 3 });
    s().undo();
    expect(s().graph.nodes[0]!.params.amount).toEqual({ kind: 'const', value: 0 });
  });

  it('ignores no-op edits and moves', () => {
    const { s } = setup();
    const g = s().addNode('util.gain', { x: 5, y: 5 });
    const n = s().past.length;
    s().setParam(g, 'amount', 0);
    s().moveNodes({ [g]: { x: 5, y: 5 } });
    expect(s().past.length).toBe(n);
    s().moveNodes({ [g]: { x: 50, y: 5 } });
    expect(s().graph.nodes[0]!.position).toEqual({ x: 50, y: 5 });
    s().undo();
    expect(s().graph.nodes[0]!.position).toEqual({ x: 5, y: 5 });
  });

  it('prunes selection after undo removes the selected node', () => {
    const { s } = setup();
    s().addNode('util.gain', { x: 0, y: 0 });
    expect(s().selection.nodes).toEqual(['gain-1']);
    s().undo();
    expect(s().selection.nodes).toEqual([]);
  });

  it('a new edit clears the redo stack', () => {
    const { s } = setup();
    s().addNode('util.gain', { x: 0, y: 0 });
    s().undo();
    expect(s().future).toHaveLength(1);
    s().addNode('io.input', { x: 0, y: 0 });
    expect(s().future).toHaveLength(0);
  });

  it('wiring into a param port binds the param and unwiring restores the constant (ADR-011)', () => {
    const { s } = setup();
    const pot = s().addNode('control.pot', { x: 0, y: 0 });
    const g = s().addNode('util.gain', { x: 0, y: 0 });
    s().setParam(g, 'amount', -12);
    expect(s().connect({ node: pot, port: 'out' }, { node: g, port: 'amount' })).toBeNull();
    expect(s().graph.edges).toHaveLength(0);
    expect(s().graph.nodes[1]!.params.amount).toMatchObject({
      kind: 'wire',
      from: { node: pot, port: 'out' },
    });
    // A second wire into the same param is refused.
    const pot2 = s().addNode('control.pot', { x: 0, y: 0 });
    expect(s().connect({ node: pot2, port: 'out' }, { node: g, port: 'amount' })).not.toBeNull();
    s().removeElements([], [`${pot}.out->${g}.amount`]);
    expect(s().graph.nodes[1]!.params.amount).toEqual({ kind: 'const', value: -12 });
    s().undo();
    expect(s().graph.nodes[1]!.params.amount?.kind).toBe('wire');
    // Deleting the source block also restores the constant.
    s().removeElements([pot]);
    expect(s().graph.nodes.find((n) => n.id === g)!.params.amount).toEqual({ kind: 'const', value: -12 });
  });
});
