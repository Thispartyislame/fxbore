import { describe, expect, it } from 'vitest';
import type { IRLine, PatchGraph } from '@fxstudio/contracts';
import {
  addNode,
  connect,
  createGraph,
  dbToRatio,
  hiddenOwner,
  lower,
  setParam,
  topoOrder,
} from '../src/index.ts';
import { DEFS, m1Patch, node } from './helpers.ts';

const P = (n: string, port: string) => ({ node: n, port });

/** Deterministic shuffle (no Math.random in tests either). */
function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

function ops(lines: IRLine[]): string[] {
  return lines.flatMap((l) => ('op' in l ? [l.op] : []));
}

describe('lower', () => {
  it('M1 patch: IR snapshot', () => {
    const { ir, diagnostics } = lower(m1Patch(), DEFS);
    expect(diagnostics).toEqual([]);
    expect(ir).toMatchSnapshot();
  });

  it('orders instances topologically with hidden pot before its owner', () => {
    const { ir } = lower(m1Patch(), DEFS);
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['gain#amount', 'in', 'gain', 'out']);
    expect(hiddenOwner('gain#amount')).toEqual({ node: 'gain', port: 'amount' });
  });

  it('is deterministic under any node/edge array order', () => {
    const g = m1Patch();
    const reference = JSON.stringify(lower(g, DEFS));
    for (const nodes of permutations(g.nodes)) {
      for (const edges of [g.edges, [...g.edges].reverse()]) {
        const shuffled: PatchGraph = { ...g, nodes, edges };
        expect(JSON.stringify(lower(shuffled, DEFS))).toBe(reference);
      }
    }
  });

  it('IR is plain data (JSON round-trips, so structured-clone safe)', () => {
    const { ir } = lower(m1Patch(), DEFS);
    expect(JSON.parse(JSON.stringify(ir))).toEqual(ir);
  });

  it('expands the pot binding into a hidden control.pot with dB range as ratios', () => {
    const { ir } = lower(m1Patch(), DEFS);
    const pot = ir.instances[0]!;
    expect(pot.blockType).toBe('control.pot');
    expect(pot.resources).toEqual([{ sym: 'gain#amount::out.out', cls: 'coreReg', lifetime: 'persistent' }]);
    expect(pot.code).toContainEqual({ op: 'cpy_cs', args: [{ phys: 'ACC32' }, { phys: 'POT0_SMTH' }] });
    expect(pot.code).toContainEqual({ op: 'addsi', args: [{ phys: 'ACC32' }, { imm: dbToRatio(-40) }] });
    const gain = ir.instances[2]!;
    expect(gain.code).toContainEqual({
      op: 'multrr',
      args: [{ sym: 'in::out.l' }, { sym: 'gain#amount::out.out' }],
    });
  });

  it('folds constant params to imm (dB -> ratio, clamped)', () => {
    let g = setParam(m1Patch(), 'gain', 'amount', { kind: 'const', value: -6 });
    let gain = lower(g, DEFS).ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(gain.code).toContainEqual({ op: 'multri', args: [{ sym: 'in::out.l' }, { imm: dbToRatio(-6) }] });
    expect(lower(g, DEFS).ir.instances.map((i) => i.nodeId)).toEqual(['in', 'gain', 'out']);

    g = setParam(m1Patch(), 'gain', 'amount', { kind: 'const', value: 100 });
    gain = lower(g, DEFS).ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(gain.code).toContainEqual({ op: 'multri', args: [{ sym: 'in::out.l' }, { imm: dbToRatio(12) }] });
  });

  it('wire bindings from a visible Pot read its output symbol and order it first', () => {
    let g = createGraph('w');
    g = addNode(g, node('z-pot', 'control.pot', { taper: { kind: 'const', value: 'log' } }));
    g = addNode(g, node('a-gain', 'util.gain'));
    g = setParam(g, 'a-gain', 'amount', {
      kind: 'wire',
      from: P('z-pot', 'out'),
      min: 0,
      max: 1,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const { ir } = lower(g, DEFS);
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['z-pot', 'a-gain']);
    expect(ir.instances[1]!.code).toContainEqual({
      op: 'multrr',
      args: [{ sym: 'a-gain::in.in.zero' }, { sym: 'z-pot::out.out' }],
    });
  });

  it('unconnected inputs read a zero-preset register', () => {
    const g = addNode(createGraph('u'), node('out', 'io.output'));
    const { ir } = lower(g, DEFS);
    expect(ir.presets).toEqual([
      { sym: 'out::in.l.zero', value: 0, format: 'auto' },
      { sym: 'out::in.r.zero', value: 0, format: 'auto' },
    ]);
    expect(ir.instances[0]!.resources.map((r) => r.sym)).toEqual(['out::in.l.zero', 'out::in.r.zero']);
  });

  it('switch/tap/lfo bindings give a clear "not yet supported" warning and use the default', () => {
    const g = setParam(m1Patch(), 'gain', 'amount', { kind: 'switch', index: 0, off: -20, on: 0 });
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'BINDING_NOT_SUPPORTED',
      severity: 'warning',
      nodeId: 'gain',
    });
    expect(diagnostics[0]!.message).toMatch(/isn't supported yet/);
    const gain = ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(gain.code).toContainEqual({ op: 'multri', args: [{ sym: 'in::out.l' }, { imm: 1 }] });
  });

  it('custom pot curves fall back to linear with a warning', () => {
    const g = setParam(m1Patch(), 'gain', 'amount', {
      kind: 'pot',
      index: 3,
      min: -20,
      max: 0,
      curve: {
        points: [
          [0, 0],
          [1, 1],
        ],
      },
      smoothingMs: 0,
      invert: false,
    });
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.map((d) => d.code)).toEqual(['BINDING_NOT_SUPPORTED']);
    expect(ops(ir.instances[0]!.code)).toEqual(['cpy_cs', 'multri', 'addsi', 'cpy_cc']);
    expect(ir.instances[0]!.code).toContainEqual({
      op: 'cpy_cs',
      args: [{ phys: 'ACC32' }, { phys: 'POT3' }],
    });
  });

  it('feedback through a delay element is cut at the delay', () => {
    let g = createGraph('fb');
    g = addNode(g, node('a', 'util.gain'));
    g = addNode(g, node('b', 'test.delay'));
    g = connect(g, P('a', 'out'), P('b', 'in'));
    g = connect(g, P('b', 'out'), P('a', 'in'));
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['b', 'a']);
    expect(ir.instances[0]!.resources).toContainEqual({
      sym: 'b::line',
      cls: 'delay',
      size: 100,
      lifetime: 'persistent',
    });
  });

  it('a delay-free cycle is reported and still lowers deterministically', () => {
    let g = createGraph('cy');
    g = addNode(g, node('a', 'util.gain'));
    g = addNode(g, node('b', 'util.gain'));
    g = connect(g, P('a', 'out'), P('b', 'in'));
    g = connect(g, P('b', 'out'), P('a', 'in'));
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.map((d) => d.code)).toContain('GRAPH_CYCLE');
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['a', 'b']);
  });

  it('codegen exceptions become diagnostics', () => {
    const defs = new Map(DEFS);
    const gain = DEFS.get('util.gain')!;
    defs.set('util.gain', { ...gain, codegen: (ctx) => void ctx.input('nope') });
    const { diagnostics } = lower(m1Patch(), defs);
    expect(diagnostics.map((d) => d.code)).toEqual(['CODEGEN_FAILED']);
  });

  it('topoOrder breaks ties by NodeId', () => {
    expect(topoOrder(['c', 'b', 'a'], [], () => false)).toEqual(['a', 'b', 'c']);
    expect(topoOrder(['c', 'b', 'a'], [['c', 'a']], () => false)).toEqual(['b', 'c', 'a']);
  });
});
