import type { BlockDef, GraphNode, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { addNode, connect, createGraph } from '../src/index.ts';

/** Test-only fake delay element (category 'time'), so cycle rules can be tested before a real delay block. */
export const fakeDelay: BlockDef = {
  type: 'test.delay',
  version: 1,
  category: 'time',
  breaksCycles: true,
  title: 'Delay',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [],
  cost: {},
  codegen(ctx) {
    ctx.emit(
      'fake_delay',
      ctx.output('out'),
      ctx.input('in'),
      ctx.alloc('line', { cls: 'delay', size: 100, lifetime: 'persistent' }),
    );
  },
  docs: {
    oneLiner: 'x',
    hearIt: { source: 'x' },
    realWorld: 'x',
    tryThis: [],
    underTheHood: { concept: 'x' },
    commonMistakes: [],
    related: { blocks: [], lessons: [] },
  },
};

/** A logic-output block for type-mismatch tests. */
export const fakeSwitch: BlockDef = {
  ...fakeDelay,
  type: 'test.switch',
  category: 'control',
  breaksCycles: false,
  title: 'Switch',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'logic' }],
  codegen() {},
};

export const DEFS: ReadonlyMap<string, BlockDef> = new Map([
  ...BLOCKS,
  [fakeDelay.type, fakeDelay],
  [fakeSwitch.type, fakeSwitch],
]);

export function node(id: string, type: string, params: Record<string, ParamBinding> = {}): GraphNode {
  return { id, type, typeVersion: DEFS.get(type)?.version ?? 1, position: { x: 0, y: 0 }, params };
}

/** M1 patch: Input -> Gain -> Output (both channels through one gain on L, R direct), gain bound to pot 0. */
export function m1Patch(): PatchGraph {
  let g = createGraph('m1', 'First sound');
  g = addNode(g, node('in', 'io.input'));
  g = addNode(
    g,
    node('gain', 'util.gain', {
      amount: { kind: 'pot', index: 0, min: -40, max: 0, curve: 'log', smoothingMs: 10, invert: false },
    }),
  );
  g = addNode(g, node('out', 'io.output'));
  g = connect(g, { node: 'in', port: 'l' }, { node: 'gain', port: 'in' });
  g = connect(g, { node: 'gain', port: 'out' }, { node: 'out', port: 'l' });
  g = connect(g, { node: 'in', port: 'r' }, { node: 'out', port: 'r' });
  return g;
}
