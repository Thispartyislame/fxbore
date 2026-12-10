import { describe, expect, it } from 'vitest';
import type { IRLine, PatchGraph } from '@fxstudio/contracts';
import { S15_MAX } from '@fxstudio/blocks';
import {
  addNode,
  BYPASS_EASE_SYM,
  BYPASS_SYM,
  FIRST_SAMPLE_SYM,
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
const ACC = { phys: 'ACC32' };

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

function ops(lines: IRLine[]): string[] {
  return lines.flatMap((l) => ('op' in l ? [l.op] : []));
}

const wire = (from: { node: string; port: string }, min: number, max: number) => ({
  kind: 'wire' as const,
  from,
  min,
  max,
  curve: 'linear' as const,
  smoothingMs: 0,
  invert: false,
});

describe('lower', () => {
  it('M1 patch: IR snapshot', () => {
    const { ir, diagnostics } = lower(m1Patch(), DEFS);
    expect(diagnostics).toEqual([]);
    expect(ir).toMatchSnapshot();
  });

  it('orders instances topologically with the hidden pot before its owner', () => {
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

  it('pot sugar: hidden control.pot reads the raw pot, the owner applies the shape', () => {
    const { ir } = lower(m1Patch(), DEFS);
    const pot = ir.instances[0]!;
    expect(pot.blockType).toBe('control.pot');
    expect(pot.resources).toEqual([{ sym: 'gain#amount::out.out', cls: 'coreReg', lifetime: 'wire' }]);
    expect(ops(pot.code)).toEqual(['cpy_cs']);
    expect(pot.code).toContainEqual({
      op: 'cpy_cs',
      args: [{ sym: 'gain#amount::out.out' }, { phys: 'POT0_SMTH' }],
    });
    const gain = ir.instances[2]!;
    // Amount is a dB level (dB / 60): log curve -40..0 dB is -40/60 + 40/60 * pot^2, then an EXP2 gain.
    expect(ops(gain.code)).toEqual([
      'multrr',
      'multri',
      'addsi',
      'cpy_cc',
      'multri',
      'addsi',
      'exp2',
      'multrr',
      'sls',
      'cpy_cc',
    ]);
    expect(gain.code).toContainEqual({ op: 'addsi', args: [ACC, { imm: -40 / 60 }] });
    expect(gain.code).toContainEqual({
      op: 'multri',
      args: [{ sym: 'gain::param.amount' }, { imm: expect.any(Number) }],
    });
    expect(gain.code).toContainEqual({ op: 'multrr', args: [ACC, { sym: 'in::out.l' }] });
    expect(gain.code).toContainEqual({ op: 'sls', args: [ACC, { imm: 2 }] });
    expect(gain.resources).toContainEqual({ sym: 'gain::param.amount', cls: 'coreReg', lifetime: 'sample' });
  });

  it('a bound gain covers -60..+12 dB: a boost on a pot is a real boost, with no warning', () => {
    const g = setParam(m1Patch(), 'gain', 'amount', {
      kind: 'pot',
      index: 0,
      min: -60,
      max: 12,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics).toEqual([]);
    const gain = ir.instances.find((i) => i.nodeId === 'gain')!;
    // -1 .. +0.2 (dB / 60) is a span of 1.2, so it is scaled by half and shifted back up once (emitShape).
    expect(gain.code).toContainEqual({ op: 'multri', args: [{ sym: 'gain#amount::out.out' }, { imm: 0.6 }] });
    expect(gain.code).toContainEqual({ op: 'addsi', args: [ACC, { imm: -0.5 }] });
    expect(gain.code).toContainEqual({ op: 'sls', args: [ACC, { imm: 1 }] });
  });

  it('a cut-only (ratio) dB setting bound above 0 dB is still capped with a beginner warning', () => {
    // No library block has a ratio dB setting above 0 dB any more; a test block keeps the safety net covered.
    const gainDef = DEFS.get('util.gain')!;
    const defs = new Map(DEFS).set('test.ratio', { ...gainDef, type: 'test.ratio' });
    let g = m1Patch();
    g = { ...g, nodes: g.nodes.map((n) => (n.id === 'gain' ? { ...n, type: 'test.ratio' } : n)) };
    g = setParam(g, 'gain', 'amount', {
      kind: 'pot',
      index: 0,
      min: -40,
      max: 6,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const { ir, diagnostics } = lower(g, defs);
    expect(diagnostics.map((d) => d.code)).toEqual(['BOUND_GAIN_CAPPED']);
    expect(diagnostics[0]!.message).toMatch(/only turn the sound down/);
    const gain = ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(gain.code).toContainEqual({
      op: 'multri',
      args: [{ sym: 'gain#amount::out.out' }, { imm: S15_MAX - dbToRatio(-40) }],
    });
  });

  it('folds constant params to imm (dB -> ratio, clamped)', () => {
    let g = setParam(m1Patch(), 'gain', 'amount', { kind: 'const', value: -6 });
    let gain = lower(g, DEFS).ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(gain.code).toContainEqual({ op: 'multri', args: [{ sym: 'in::out.l' }, { imm: dbToRatio(-6) }] });
    expect(lower(g, DEFS).ir.instances.map((i) => i.nodeId)).toEqual(['in', 'gain', 'out']);

    g = setParam(m1Patch(), 'gain', 'amount', { kind: 'const', value: 100 });
    gain = lower(g, DEFS).ir.instances.find((i) => i.nodeId === 'gain')!;
    expect(ops(gain.code)).toEqual(['multri', 'sls', 'cpy_cc']);
  });

  it('an identity wire passes the source register straight through', () => {
    let g = createGraph('w');
    g = addNode(g, node('z-pot', 'control.pot', { taper: { kind: 'const', value: 'log' } }));
    g = addNode(g, node('a-mix', 'util.mixer'));
    g = setParam(g, 'a-mix', 'mix', wire(P('z-pot', 'out'), 0, 100));
    const { ir } = lower(g, DEFS);
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['z-pot', 'a-mix']);
    const mix = ir.instances[1]!;
    expect(mix.code).toContainEqual({ op: 'multrr', args: [ACC, { sym: 'z-pot::out.out' }] });
    expect(mix.resources.map((r) => r.sym)).not.toContain('a-mix::param.mix');
  });

  it('a non-identity wire is normalized by the param scale', () => {
    let g = createGraph('w');
    g = addNode(g, node('p', 'control.pot'));
    g = addNode(g, node('d', 'time.delay'));
    g = setParam(g, 'd', 'time', wire(P('p', 'out'), 120, 480));
    const d = lower(g, DEFS).ir.instances.find((i) => i.nodeId === 'd')!;
    // A delay length (boundAsLength): the scale and the shortest time are written half an S.15 step above the
    // nearest step, because the assembler truncates (ADR-012); the S.31 rest of 0.2 (0.4 of a step, 1.2e-5 of
    // full scale) is under 0.01% of 0.2, so no ADDI.
    expect(d.code).toContainEqual({
      op: 'multri',
      args: [{ sym: 'p::out.out' }, { imm: (Math.round(0.6 * 32768) + 0.5) / 32768 }],
    });
    expect(d.code).toContainEqual({
      op: 'addsi',
      args: [ACC, { imm: (Math.round(0.2 * 32768) + 0.5) / 32768 }],
    });
    expect(d.code).toContainEqual({
      op: 'multri',
      args: [{ sym: 'd::param.time' }, { imm: 28800.5 / 32768 }],
    });
  });

  it('unconnected inputs read an S.31 zero-preset register', () => {
    const g = addNode(createGraph('u'), node('out', 'io.output'));
    const { ir } = lower(g, DEFS);
    expect(ir.presets).toEqual([
      { sym: 'out::in.l.zero', value: 0, format: 'S.31' },
      { sym: 'out::in.r.zero', value: 0, format: 'S.31' },
      // ADR-028: every program with an Output gets the footswitch bypass registers, starting on (0 = not bypassed).
      { sym: BYPASS_EASE_SYM, value: 0, format: 'S.31' },
      { sym: BYPASS_SYM, value: 0, format: 'S.31' },
      // ADR-030: all ones on the first sample, so the bypass starts where ENABLE is.
      { sym: FIRST_SAMPLE_SYM, value: -1, format: 'int' },
    ]);
  });

  it('switch / tap / lfo sugar expand into hidden control blocks', () => {
    const sw = lower(
      setParam(m1Patch(), 'gain', 'amount', { kind: 'switch', index: 1, off: -20, on: 0 }),
      DEFS,
    );
    expect(sw.diagnostics).toEqual([]); // on = 0 dB is quietly held at 0.99997
    expect(sw.ir.instances[0]).toMatchObject({ nodeId: 'gain#amount', blockType: 'control.switch' });

    let g = createGraph('t');
    g = addNode(
      g,
      node('d', 'time.delay', {
        time: { kind: 'tap', min: 1, max: 500, curve: 'linear', smoothingMs: 0, invert: false },
      }),
    );
    const tap = lower(g, DEFS);
    expect(tap.diagnostics.map((d) => d.code)).toEqual(['GRAPH_NO_OUTPUT']);
    expect(tap.ir.instances[0]!.blockType).toBe('control.tap');
    // range = 500 ms; Time is exactly the tapped period (ADR-023): x * 500 ms, then at least 1 ms (Time / 600).
    expect(tap.ir.instances[0]!.code).toContainEqual({ comment: 'Tap tempo: period / 24000 samples' });
    const owner = tap.ir.instances[1]!.code;
    expect(owner).toContainEqual({ comment: 'Time: the time between taps' });
    const scale = owner.find((l) => 'op' in l && l.op === 'multri') as {
      args: Array<{ sym?: string; imm?: number }>;
    };
    expect(scale.args[0]).toEqual({ sym: 'd#time::out.out' });
    expect(scale.args[1]!.imm!).toBeCloseTo(500 / 600, 4);

    const lfo = lower(
      setParam(m1Patch(), 'gain', 'amount', {
        kind: 'lfo',
        shape: 'square',
        rateHz: 3,
        min: -20,
        max: -3,
        curve: 'linear',
        smoothingMs: 0,
        invert: false,
      }),
      DEFS,
    );
    expect(lfo.diagnostics.map((d) => d.code)).toEqual(['BINDING_NOT_SUPPORTED']);
    expect(lfo.ir.instances[0]!.blockType).toBe('control.lfo');
    expect(lfo.ir.presets).toEqual([
      { sym: 'gain#amount::lfo.F', value: (2 * Math.PI * 3) / 48000, format: 'S.31' },
      { sym: BYPASS_EASE_SYM, value: 0, format: 'S.31' }, // ADR-028
      { sym: BYPASS_SYM, value: 0, format: 'S.31' },
      { sym: FIRST_SAMPLE_SYM, value: -1, format: 'int' }, // ADR-030
    ]);
  });

  it('custom curves fall back to linear with a warning', () => {
    const g = setParam(m1Patch(), 'gain', 'amount', {
      kind: 'pot',
      index: 3,
      min: -20,
      max: -1,
      curve: {
        points: [
          [0, 0],
          [1, 1],
        ],
      },
      smoothingMs: 0,
      invert: false,
    });
    const { diagnostics } = lower(g, DEFS);
    expect(diagnostics.map((d) => d.code)).toEqual(['BINDING_NOT_SUPPORTED']);
  });

  it('feedback through a delay: cut at the delay, and the loop wire persists to the next sample', () => {
    let g = createGraph('fb');
    g = addNode(g, node('a', 'util.gain'));
    g = addNode(g, node('b', 'time.delay'));
    g = connect(g, P('a', 'out'), P('b', 'in'));
    g = connect(g, P('b', 'out'), P('a', 'in'));
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(ir.instances.map((i) => i.nodeId)).toEqual(['b', 'a']);
    const a = ir.instances[1]!;
    expect(a.resources).toContainEqual({ sym: 'a::out.out', cls: 'coreReg', lifetime: 'persistent' });
    expect(ir.instances[0]!.resources).toContainEqual({
      sym: 'b::out.out',
      cls: 'coreReg',
      lifetime: 'wire',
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

  it('a whole M2 pedal lowers without errors (snapshot)', () => {
    let g = createGraph('m2', 'Echo pedal');
    g = addNode(g, node('in', 'io.input'));
    g = addNode(g, node('drive', 'dyn.drive'));
    g = addNode(g, node('tone', 'filter.onepole'));
    g = addNode(g, node('trem', 'mod.tremolo'));
    g = addNode(g, node('chorus', 'mod.chorus'));
    g = addNode(g, node('delay', 'time.delay'));
    g = addNode(g, node('mix', 'util.mixer'));
    g = addNode(g, node('out', 'io.output'));
    g = addNode(g, node('tap', 'control.tap'));
    g = addNode(g, node('pot', 'control.pot'));
    g = addNode(g, node('lfo', 'control.lfo'));
    g = addNode(g, node('sw', 'control.switch', { mode: { kind: 'const', value: 'toggle' } }));
    g = connect(g, P('in', 'l'), P('drive', 'in'), DEFS);
    g = connect(g, P('drive', 'out'), P('tone', 'in'), DEFS);
    g = connect(g, P('tone', 'out'), P('trem', 'in'), DEFS);
    g = connect(g, P('trem', 'out'), P('chorus', 'in'), DEFS);
    g = connect(g, P('chorus', 'out'), P('delay', 'in'), DEFS);
    g = connect(g, P('chorus', 'out'), P('mix', 'dry'), DEFS);
    g = connect(g, P('delay', 'out'), P('mix', 'wet'), DEFS);
    g = connect(g, P('mix', 'out'), P('out', 'l'), DEFS);
    g = connect(g, P('mix', 'out'), P('out', 'r'), DEFS);
    g = connect(g, P('tap', 'out'), P('delay', 'time'), DEFS);
    g = connect(g, P('pot', 'out'), P('tone', 'freq'), DEFS);
    g = connect(g, P('lfo', 'out'), P('trem', 'depth'), DEFS);
    g = connect(g, P('sw', 'out'), P('mix', 'mix'), DEFS);
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(ir).toMatchSnapshot();
  });

  it('topoOrder breaks ties by NodeId', () => {
    expect(topoOrder(['c', 'b', 'a'], [], () => false)).toEqual(['a', 'b', 'c']);
    expect(topoOrder(['c', 'b', 'a'], [['c', 'a']], () => false)).toEqual(['b', 'c', 'a']);
  });
});

describe('index params must be whole numbers', () => {
  const potGraph = (index: number) => {
    let g = createGraph('idx');
    g = addNode(g, node('pot', 'control.pot', { index: { kind: 'const', value: index } }));
    g = addNode(g, node('out', 'io.output'));
    return g;
  };

  it('a pot number of 3.27 is rejected in plain words and lowering emits no code', () => {
    const { ir, diagnostics } = lower(potGraph(3.27), DEFS);
    const d = diagnostics.find((x) => x.code === 'PARAM_NOT_WHOLE_NUMBER')!;
    expect(d.severity).toBe('error');
    expect(d.message).toBe(
      'Pot number has to be a whole number (like 1, 2 or 3), but it is set to 3.27. Pick one of the numbered choices.',
    );
    expect(d.nodeId).toBe('pot');
    expect(d.paramId).toBe('index');
    expect(ir.instances).toEqual([]);
    expect(ir.presets).toEqual([]);
  });

  it('whole pot numbers still lower', () => {
    const { ir, diagnostics } = lower(potGraph(3), DEFS);
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(JSON.stringify(ir)).toContain('POT2_SMTH'); // Pot 3 for the user is the chip's POT2
  });

  it('a switch number of 1.5 and a pot binding to Pot 2.5, 6 or -1 are rejected', () => {
    let g = m1Patch();
    g = addNode(g, node('sw', 'control.switch', { index: { kind: 'const', value: 1.5 } }));
    expect(lower(g, DEFS).diagnostics.map((d) => d.code)).toContain('PARAM_NOT_WHOLE_NUMBER');
    for (const index of [2.5, 6, -1]) {
      const b = { kind: 'pot', index, min: -40, max: 0, curve: 'log', smoothingMs: 0, invert: false };
      const r = lower(setParam(m1Patch(), 'gain', 'amount', b as never), DEFS);
      expect(r.diagnostics.find((d) => d.code === 'PARAM_NOT_WHOLE_NUMBER')?.message).toContain(
        `follows Pot number ${index + 1}, but the pedal only has Pots 1 to 6.`,
      );
      expect(r.ir.instances).toEqual([]);
    }
    const sw = { kind: 'switch', index: 5, off: -20, on: 0 };
    expect(
      lower(setParam(m1Patch(), 'gain', 'amount', sw as never), DEFS).diagnostics.find(
        (d) => d.code === 'PARAM_NOT_WHOLE_NUMBER',
      )?.message,
    ).toContain('follows footswitch number 6, but the pedal only has footswitches 1 to 5.');
  });

  it('a value that is not a number (NaN) is refused too', () => {
    const g = setParam(m1Patch(), 'gain', 'amount', { kind: 'const', value: NaN });
    const { ir, diagnostics } = lower(g, DEFS);
    expect(diagnostics.map((d) => d.code)).toContain('PARAM_BAD_VALUE');
    expect(ir.instances).toEqual([]);
  });

  it('fractions are fine for params with a unit (delay time 12.5 ms)', () => {
    let g = createGraph('ms');
    g = addNode(g, node('d', 'time.delay', { time: { kind: 'const', value: 12.5 } }));
    g = addNode(g, node('out', 'io.output'));
    const r = lower(g, DEFS);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.ir.instances.length).toBeGreaterThan(0);
  });
});

describe('IRInstance.title (ADR-014)', () => {
  it('is the node label, else the block title; hidden controls name their owner and param', () => {
    let g = m1Patch();
    g = { ...g, nodes: g.nodes.map((n) => (n.id === 'out' ? { ...n, label: 'Main out' } : n)) };
    const { ir } = lower(g, DEFS);
    expect(Object.fromEntries(ir.instances.map((i) => [i.nodeId, i.title]))).toEqual({
      'gain#amount': 'Gain: Amount (Pot)',
      in: 'Input',
      gain: 'Gain',
      out: 'Main out',
    });
  });
});
