import { describe, expect, it } from 'vitest';
import { applyPatches, enablePatches, produceWithPatches } from 'immer';
import {
  addNode,
  connect,
  createGraph,
  disconnect,
  GraphError,
  moveNode,
  mutate,
  removeNode,
  setParam,
} from '../src/index.ts';
import { m1Patch, node } from './helpers.ts';

enablePatches();

describe('graph model', () => {
  it('addNode returns a new graph and leaves the old one alone', () => {
    const g0 = createGraph('p');
    const g1 = addNode(g0, node('a', 'io.input'));
    expect(g0.nodes).toHaveLength(0);
    expect(g1.nodes.map((n) => n.id)).toEqual(['a']);
    expect(g1.globals).toBe(g0.globals); // structural sharing
  });

  it('addNode rejects duplicate ids', () => {
    const g = addNode(createGraph('p'), node('a', 'io.input'));
    expect(() => addNode(g, node('a', 'io.output'))).toThrow(GraphError);
  });

  it('removeNode drops its edges and wire bindings that read from it', () => {
    let g = m1Patch();
    g = addNode(g, node('pot', 'control.pot'));
    g = setParam(g, 'gain', 'amount', {
      kind: 'wire',
      from: { node: 'pot', port: 'out' },
      min: 0,
      max: 1,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const before = g;
    g = removeNode(g, 'gain');
    expect(g.nodes.map((n) => n.id)).toEqual(['in', 'out', 'pot']);
    expect(g.edges.map((e) => e.id)).toEqual(['in.r->out.r']);
    expect(before.nodes).toHaveLength(4);

    const g2 = removeNode(before, 'pot');
    expect(g2.nodes.find((n) => n.id === 'gain')!.params.amount).toBeUndefined();
  });

  it('removeNode of a missing node is a no-op', () => {
    const g = m1Patch();
    expect(removeNode(g, 'nope')).toBe(g);
  });

  it('connect / disconnect by id and by ports', () => {
    let g = createGraph('p');
    g = addNode(g, node('a', 'io.input'));
    g = addNode(g, node('b', 'io.output'));
    g = connect(g, { node: 'a', port: 'l' }, { node: 'b', port: 'l' });
    g = connect(g, { node: 'a', port: 'r' }, { node: 'b', port: 'r' }, undefined, 'custom');
    expect(g.edges.map((e) => e.id)).toEqual(['a.l->b.l', 'custom']);
    expect(() => connect(g, { node: 'a', port: 'l' }, { node: 'b', port: 'l' })).toThrow(GraphError);
    expect(disconnect(g, 'custom').edges).toHaveLength(1);
    expect(disconnect(g, { node: 'a', port: 'l' }, { node: 'b', port: 'l' }).edges.map((e) => e.id)).toEqual([
      'custom',
    ]);
  });

  it('setParam sets and clears bindings', () => {
    let g = m1Patch();
    g = setParam(g, 'gain', 'amount', { kind: 'const', value: -6 });
    expect(g.nodes[1]!.params.amount).toEqual({ kind: 'const', value: -6 });
    g = setParam(g, 'gain', 'amount', undefined);
    expect('amount' in g.nodes[1]!.params).toBe(false);
    expect(() => setParam(g, 'nope', 'x', { kind: 'const', value: 1 })).toThrow(GraphError);
  });

  it('moveNode changes only the position', () => {
    const g = m1Patch();
    const g2 = moveNode(g, 'out', { x: 300, y: 40 });
    expect(g2.nodes[2]!.position).toEqual({ x: 300, y: 40 });
    expect(g.nodes[2]!.position).toEqual({ x: 0, y: 0 });
    expect(g2.nodes[0]).toBe(g.nodes[0]);
  });

  it('mutators produce small Immer patches that undo cleanly', () => {
    const g = m1Patch();
    const [next, patches, inverse] = produceWithPatches(g, (d) => {
      mutate.moveNode(d, 'gain', { x: 10, y: 20 });
    });
    expect(patches).toEqual([{ op: 'replace', path: ['nodes', 1, 'position'], value: { x: 10, y: 20 } }]);
    expect(applyPatches(next, inverse)).toEqual(g);

    const [, p2, inv2] = produceWithPatches(g, (d) => mutate.removeNode(d, 'in'));
    expect(applyPatches(applyPatches(g, p2), inv2)).toEqual(g);
  });
});
