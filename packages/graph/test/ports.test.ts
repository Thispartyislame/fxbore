import { describe, expect, it } from 'vitest';
import { applyPatches, enablePatches, produceWithPatches } from 'immer';
import {
  addNode,
  connect,
  createGraph,
  disconnect,
  edgesOf,
  lower,
  mutate,
  portsOf,
  removeNode,
  setParam,
  validateEdge,
  validateGraph,
} from '../src/index.ts';
import { DEFS, node } from './helpers.ts';

enablePatches();

const P = (n: string, port: string) => ({ node: n, port });
const gainDef = DEFS.get('util.gain')!;

function patch() {
  let g = createGraph('ports');
  g = addNode(g, node('in', 'io.input'));
  g = addNode(g, node('gain', 'util.gain', { amount: { kind: 'const', value: -6 } }));
  g = addNode(g, node('out', 'io.output'));
  g = addNode(g, node('pot', 'control.pot'));
  g = addNode(g, node('pot2', 'control.pot'));
  g = connect(g, P('in', 'l'), P('gain', 'in'), DEFS);
  g = connect(g, P('gain', 'out'), P('out', 'l'), DEFS);
  return g;
}

describe('ADR-011: params are control ports', () => {
  it('portsOf adds one optional control input per bindable number param, same id', () => {
    const { inputs, outputs } = portsOf(undefined, gainDef);
    expect(inputs.map((p) => p.id)).toEqual(['in', 'amount']);
    expect(inputs[1]).toEqual({ id: 'amount', label: 'Amount', type: 'control', optional: true });
    expect(outputs).toBe(gainDef.outputs);
    // non-bindable params (pot index, taper, ...) get no port
    expect(portsOf(undefined, DEFS.get('control.pot')!).inputs).toEqual([]);
  });

  it('connect onto a param port stores a wire binding, not an edge', () => {
    const g = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    expect(g.edges).toHaveLength(2);
    expect(g.nodes.find((n) => n.id === 'gain')!.params.amount).toEqual({
      kind: 'wire',
      from: P('pot', 'out'),
      min: -60,
      max: 12,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
      restore: -6,
    });
  });

  it('edgesOf lists param wires as virtual edges', () => {
    const g = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    expect(edgesOf(g).map((e) => e.id)).toEqual(['in.l->gain.in', 'gain.out->out.l', 'pot.out->gain.amount']);
  });

  it('disconnect (by id or by ports) restores the last constant', () => {
    const g = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    const byId = disconnect(g, 'pot.out->gain.amount');
    expect(byId.nodes.find((n) => n.id === 'gain')!.params.amount).toEqual({ kind: 'const', value: -6 });
    const byPorts = disconnect(g, P('pot', 'out'), P('gain', 'amount'));
    expect(byPorts).toEqual(byId);
    expect(byId.edges).toEqual(g.edges);
  });

  it('a param that had no constant goes back to the block default', () => {
    let g = setParam(patch(), 'gain', 'amount', undefined);
    g = connect(g, P('pot', 'out'), P('gain', 'amount'), DEFS);
    g = disconnect(g, 'pot.out->gain.amount');
    expect('amount' in g.nodes.find((n) => n.id === 'gain')!.params).toBe(false);
  });

  it('rewiring keeps the original constant to restore', () => {
    let g = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    g = disconnect(g, 'pot.out->gain.amount');
    g = connect(g, P('pot2', 'out'), P('gain', 'amount'), DEFS);
    g = disconnect(g, 'pot2.out->gain.amount');
    expect(g.nodes.find((n) => n.id === 'gain')!.params.amount).toEqual({ kind: 'const', value: -6 });
  });

  it('removing the source node restores the constant too', () => {
    const g = removeNode(connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS), 'pot');
    expect(g.nodes.find((n) => n.id === 'gain')!.params.amount).toEqual({ kind: 'const', value: -6 });
  });

  it('connect on a param port produces one Immer patch and undoes cleanly', () => {
    const g = patch();
    const [next, p, inv] = produceWithPatches(g, (d) =>
      mutate.connect(d, P('pot', 'out'), P('gain', 'amount'), DEFS),
    );
    expect(p).toHaveLength(1);
    expect(p[0]!.path).toEqual(['nodes', 1, 'params', 'amount']);
    expect(applyPatches(next, inv)).toEqual(g);
  });

  it('validateEdge accepts control into a param port and rejects a second wire', () => {
    const g = patch();
    expect(validateEdge(g, P('pot', 'out'), P('gain', 'amount'), DEFS)).toBeNull();
    const g2 = connect(g, P('pot', 'out'), P('gain', 'amount'), DEFS);
    expect(validateEdge(g2, P('pot2', 'out'), P('gain', 'amount'), DEFS)!.code).toBe('WIRE_INPUT_TAKEN');
    expect(validateEdge(g2, P('pot', 'out'), P('gain', 'amount'), DEFS)!.code).toBe('WIRE_DUPLICATE');
    expect(validateEdge(g, P('in', 'r'), P('gain', 'amount'), DEFS)!.code).toBe('WIRE_TYPE_MISMATCH');
  });

  it('a switch/pot sugar binding also occupies the port', () => {
    const g = setParam(patch(), 'gain', 'amount', { kind: 'switch', index: 0, off: -20, on: 0 });
    expect(validateEdge(g, P('pot', 'out'), P('gain', 'amount'), DEFS)!.code).toBe('WIRE_INPUT_TAKEN');
  });

  it('logic signals may drive control inputs', () => {
    const g = addNode(patch(), node('sw', 'test.switch'));
    expect(validateEdge(g, P('sw', 'out'), P('gain', 'amount'), DEFS)).toBeNull();
  });

  it('a param wired from its own block is a self-loop', () => {
    const g = setParam(patch(), 'pot', 'index', { kind: 'const', value: 0 });
    expect(validateEdge(g, P('gain', 'out'), P('gain', 'amount'), DEFS)!.code).toBe('WIRE_SELF_LOOP');
  });

  it('validateGraph is clean with a param wire', () => {
    const g = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    expect(validateGraph(g, DEFS).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('lowering treats a stored edge into a param port like a wire binding', () => {
    const viaBinding = connect(patch(), P('pot', 'out'), P('gain', 'amount'), DEFS);
    const viaEdge = connect(patch(), P('pot', 'out'), P('gain', 'amount')); // no defs -> stored as an edge
    expect(viaEdge.edges).toHaveLength(3);
    const a = lower(viaBinding, DEFS).ir;
    const b = lower(viaEdge, DEFS).ir;
    expect(b.instances.map((i) => i.nodeId)).toEqual(a.instances.map((i) => i.nodeId));
    expect(b.instances.find((i) => i.nodeId === 'gain')).toEqual(
      a.instances.find((i) => i.nodeId === 'gain'),
    );
  });
});
