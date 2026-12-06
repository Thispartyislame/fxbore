import { describe, expect, it } from 'vitest';
import { addNode, connect, createGraph, setParam, validateEdge, validateGraph } from '../src/index.ts';
import { DEFS, m1Patch, node } from './helpers.ts';

const P = (n: string, port: string) => ({ node: n, port });

function base() {
  let g = createGraph('v');
  for (const [id, type] of [
    ['in', 'io.input'],
    ['g1', 'util.gain'],
    ['g2', 'util.gain'],
    ['out', 'io.output'],
    ['pot', 'control.pot'],
    ['sw', 'test.switch'],
    ['dl', 'test.delay'],
  ] as const) {
    g = addNode(g, node(id, type));
  }
  return g;
}

describe('validateEdge', () => {
  it('accepts a good wire', () => {
    expect(validateEdge(base(), P('in', 'l'), P('g1', 'in'), DEFS)).toBeNull();
  });

  it('rejects control into audio with a beginner message and a suggestion', () => {
    const d = validateEdge(base(), P('pot', 'out'), P('g1', 'in'), DEFS)!;
    expect(d.code).toBe('WIRE_TYPE_MISMATCH');
    expect(d.severity).toBe('error');
    expect(d.message).toBe(
      "A knob signal can't plug into a sound input. Try connecting it to the Gain block's 'Amount' instead.",
    );
    expect(d.detail).toContain("'control'");
    expect(d.detail).toContain("'audio'");
  });

  it('rejects logic into audio', () => {
    const d = validateEdge(base(), P('sw', 'out'), P('out', 'l'), DEFS)!;
    expect(d.code).toBe('WIRE_TYPE_MISMATCH');
    expect(d.message).toMatch(/^An on\/off signal can't plug into a sound input\./);
  });

  it('rejects unknown ports, and explains reversed wires', () => {
    expect(validateEdge(base(), P('in', 'nope'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_UNKNOWN_PORT');
    expect(validateEdge(base(), P('in', 'l'), P('g1', 'nope'), DEFS)!.code).toBe('WIRE_UNKNOWN_PORT');
    const rev = validateEdge(base(), P('g1', 'in'), P('g2', 'in'), DEFS)!;
    expect(rev.code).toBe('WIRE_UNKNOWN_PORT');
    expect(rev.message).toMatch(/start at an output/);
  });

  it('rejects unknown nodes and block types', () => {
    expect(validateEdge(base(), P('zzz', 'l'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_UNKNOWN_NODE');
    const g = addNode(base(), node('alien', 'alien.block'));
    expect(validateEdge(g, P('alien', 'x'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_UNKNOWN_BLOCK');
  });

  it('rejects self-loops', () => {
    expect(validateEdge(base(), P('g1', 'out'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_SELF_LOOP');
  });

  it('allows one wire per input', () => {
    const g = connect(base(), P('in', 'l'), P('g1', 'in'));
    expect(validateEdge(g, P('in', 'r'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_INPUT_TAKEN');
    expect(validateEdge(g, P('in', 'l'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_DUPLICATE');
    // but one output may feed many inputs
    expect(validateEdge(g, P('in', 'l'), P('g2', 'in'), DEFS)).toBeNull();
  });

  it('rejects a cycle without a delay, allows one through a delay', () => {
    let g = connect(base(), P('g1', 'out'), P('g2', 'in'));
    const d = validateEdge(g, P('g2', 'out'), P('g1', 'in'), DEFS)!;
    expect(d.code).toBe('WIRE_CYCLE');
    expect(d.message).toMatch(/Delay block/);

    g = connect(g, P('g2', 'out'), P('dl', 'in'));
    expect(validateEdge(g, P('dl', 'out'), P('g1', 'in'), DEFS)).toBeNull();
  });

  it('sees cycles through wire bindings', () => {
    const g = setParam(base(), 'g2', 'amount', {
      kind: 'wire',
      from: P('g1', 'out'),
      min: 0,
      max: 1,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    expect(validateEdge(g, P('g2', 'out'), P('g1', 'in'), DEFS)!.code).toBe('WIRE_CYCLE');
  });
});

describe('validateGraph', () => {
  it('M1 patch is clean', () => {
    expect(validateGraph(m1Patch(), DEFS)).toEqual([]);
  });

  it('reports bad params, unknown blocks and missing output', () => {
    let g = createGraph('x');
    g = addNode(
      g,
      node('a', 'util.gain', { amount: { kind: 'const', value: 99 }, bogus: { kind: 'const', value: 1 } }),
    );
    g = addNode(g, node('b', 'mystery'));
    g = addNode(
      g,
      node('p', 'control.pot', {
        index: { kind: 'pot', index: 1, min: 0, max: 1, curve: 'linear', smoothingMs: 0, invert: false },
      }),
    );
    const codes = validateGraph(g, DEFS).map((d) => d.code);
    expect(codes).toEqual([
      'PARAM_OUT_OF_RANGE',
      'PARAM_UNKNOWN',
      'BLOCK_UNKNOWN',
      'PARAM_NOT_BINDABLE',
      'GRAPH_NO_OUTPUT',
    ]);
  });

  it('reports a delay-free cycle once, and not one through a delay', () => {
    let g = connect(base(), P('g1', 'out'), P('g2', 'in'));
    g = connect(g, P('g2', 'out'), P('g1', 'in'));
    const ds = validateGraph(g, DEFS).filter((d) => d.code === 'GRAPH_CYCLE');
    expect(ds).toHaveLength(1);
    expect(ds[0]!.detail).toContain('g1, g2');

    let h = connect(base(), P('g1', 'out'), P('dl', 'in'));
    h = connect(h, P('dl', 'out'), P('g1', 'in'));
    expect(validateGraph(h, DEFS).filter((d) => d.severity === 'error')).toEqual([]);
  });
});
