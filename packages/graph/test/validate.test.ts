import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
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
      "A control signal can't plug into a sound input. Try the Gain block's 'Amount' input instead.",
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

describe('plain-language messages (A3 audit)', () => {
  const shape = { min: -20, max: 0, curve: 'linear' as const, smoothingMs: 0, invert: false };

  it('a block title that starts a sentence is capitalised; inside a sentence it stays lower case', () => {
    const unknownOut = validateEdge(base(), P('g1', 'nope'), P('g2', 'in'), DEFS)!;
    expect(unknownOut.code).toBe('WIRE_UNKNOWN_PORT');
    expect(unknownOut.message).toBe('The Gain block has no output called "nope".');
    const unknownIn = validateEdge(base(), P('in', 'l'), P('g1', 'nope'), DEFS)!;
    expect(unknownIn.message).toBe('The Gain block has no input called "nope".');
    const reversed = validateEdge(base(), P('g1', 'in'), P('g2', 'in'), DEFS)!;
    expect(reversed.message).toContain("Try dragging from the Gain block's output instead.");

    let g = addNode(createGraph('x'), node('a', 'util.gain', { leftover_Key: { kind: 'const', value: 1 } }));
    g = addNode(g, { ...node('b', 'util.gain'), typeVersion: 99 });
    const ds = validateGraph(g, DEFS);
    const unknown = ds.find((d) => d.code === 'PARAM_UNKNOWN')!;
    // The raw key is shown exactly as stored: there is no label for a setting the block doesn't have.
    expect(unknown.message).toBe(
      'The Gain block has a leftover setting called "leftover_Key" that it doesn\'t use. It will be ignored.',
    );
    expect(unknown.paramId).toBe('leftover_Key');
    expect(ds.find((d) => d.code === 'BLOCK_NEWER_VERSION')!.message).toBe(
      'The Gain block was made with a newer version of the app and may not sound the same here.',
    );
  });

  it('a user label is quoted as typed, even at the start of a sentence', () => {
    let g = addNode(createGraph('x'), { ...node('a', 'util.gain'), label: 'the big boost' });
    g = addNode(g, node('b', 'util.gain'));
    expect(validateEdge(g, P('a', 'nope'), P('b', 'in'), DEFS)!.message).toBe(
      '"the big boost" has no output called "nope".',
    );
  });

  it('WIRE_INPUT_TAKEN fires when the setting already follows a pot, switch, tap or LFO, and says which', () => {
    const cases: Array<[ParamBinding, string]> = [
      [{ kind: 'pot', index: 1, ...shape }, 'Pot 2'],
      [{ kind: 'switch', index: 4, off: -20, on: 0 }, 'footswitch 5'],
      [{ kind: 'tap', ...shape }, 'the tap tempo'],
      [{ kind: 'lfo', shape: 'sine', rateHz: 2, ...shape }, 'a wobble (LFO)'],
    ];
    for (const [binding, words] of cases) {
      const g = setParam(base(), 'g1', 'amount', binding);
      const d = validateEdge(g, P('pot', 'out'), P('g1', 'amount'), DEFS)!;
      expect(d.code, binding.kind).toBe('WIRE_INPUT_TAKEN');
      expect(d.message).toBe(
        `The 'Amount' setting already follows ${words}. A setting can follow only one thing: set it back to a fixed value first, then connect the wire.`,
      );
      expect(d.detail).toContain(`a '${binding.kind}' binding`);
    }
    // A constant is not a binding: a wire may replace it.
    const c = setParam(base(), 'g1', 'amount', { kind: 'const', value: -6 });
    expect(validateEdge(c, P('pot', 'out'), P('g1', 'amount'), DEFS)).toBeNull();
  });

  it('WIRE_INPUT_TAKEN names the block whose wire is already there', () => {
    const g = connect(base(), P('in', 'l'), P('g1', 'in'));
    expect(validateEdge(g, P('in', 'r'), P('g1', 'in'), DEFS)!.message).toBe(
      "The 'In' input already has a wire from the Input block. Each input takes one wire; to combine two signals, use a Mixer block.",
    );
    const w = connect(base(), P('pot', 'out'), P('g1', 'amount'), DEFS);
    expect(validateEdge(w, P('sw', 'out'), P('g1', 'amount'), DEFS)!.message).toBe(
      "The 'Amount' input already has a wire from the Pot block. Each input takes one wire; to combine two signals, use a Mixer block.",
    );
  });
});
