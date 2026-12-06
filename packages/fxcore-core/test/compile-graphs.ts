/**
 * Test graphs for compile(): built with the real pipeline (@fxstudio/graph `lower` + @fxstudio/blocks
 * `BLOCKS`), imported through the package roots only (CONTRACTS.md rule 5).
 */
import type { BlockDef, IR, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { addNode, connect, createGraph, lower, setParam } from '@fxstudio/graph';

export interface Case {
  name: string;
  graph: PatchGraph;
}

type Spec = [id: string, type: string, params?: Record<string, ParamBinding>];
type Wire = [from: string, to: string];

const c = (value: number | string | boolean): ParamBinding => ({ kind: 'const', value });

/** Build a graph from nodes and `node.port -> node.port` wires. */
export function graph(name: string, nodes: Spec[], wires: Wire[] = []): PatchGraph {
  let g = createGraph(`g-${name}`, name);
  nodes.forEach(([id, type, params], i) => {
    const def = BLOCKS.get(type);
    if (!def) throw new Error(`unknown block ${type}`);
    g = addNode(g, { id, type, typeVersion: def.version, position: { x: i * 10, y: 0 }, params: {} });
    for (const [k, v] of Object.entries(params ?? {})) g = setParam(g, id, k, v);
  });
  for (const [a, b] of wires) {
    const [fn, fp] = a.split('.') as [string, string];
    const [tn, tp] = b.split('.') as [string, string];
    g = connect(g, { node: fn, port: fp }, { node: tn, port: tp }, BLOCKS);
  }
  return g;
}

export function lowerGraph(g: PatchGraph): IR {
  const { ir, diagnostics } = lower(g, BLOCKS);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  if (errors.length)
    throw new Error(
      `lowering ${g.globals.programName}: ${errors.map((d) => d.detail ?? d.message).join('; ')}`,
    );
  // Until lowering sets `IRInstance.title` itself (ADR-014, A2), give every instance its block's title so
  // titled section comments go through the official assembler too.
  for (const i of ir.instances) i.title ??= BLOCKS.get(i.blockType)?.title ?? i.blockType;
  return ir;
}

/** A binding that exercises every sugar kind on a bindable number param. */
function bindingsFor(def: BlockDef): Array<[string, ParamBinding]> {
  const out: Array<[string, ParamBinding]> = [];
  const kinds = ['pot', 'lfo', 'tap', 'switch'] as const;
  def.params
    .filter((p) => p.bindable && p.kind === 'number')
    .forEach((p, i) => {
      const lo = p.min ?? 0;
      const hi = p.max ?? 1;
      const shape = { min: lo, max: hi, curve: 'linear' as const, smoothingMs: 0, invert: false };
      const k = kinds[i % kinds.length];
      if (k === 'pot') out.push([p.id, { kind: 'pot', index: (i % 6) as 0, ...shape }]);
      else if (k === 'lfo') out.push([p.id, { kind: 'lfo', shape: 'sine', rateHz: 2, ...shape }]);
      else if (k === 'tap') out.push([p.id, { kind: 'tap', ...shape }]);
      else out.push([p.id, { kind: 'switch', index: 1, off: lo, on: hi }]);
    });
  return out;
}

/** Wrap one block between Input and Output (audio in/out where it has them). */
function single(def: BlockDef, params: Record<string, ParamBinding>): PatchGraph {
  const nodes: Spec[] = [
    ['in', 'io.input'],
    ['b', def.type, params],
    ['out', 'io.output'],
  ];
  const wires: Wire[] = [];
  const audioIn = def.inputs.filter((p) => p.type === 'audio');
  const outPort = def.outputs[0];
  if (def.type === 'io.input' || def.type === 'io.output') {
    return graph(
      def.type,
      [
        ['in', 'io.input'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'out.l'],
        ['in.r', 'out.r'],
      ],
    );
  }
  audioIn.forEach((p, i) => wires.push([i === 0 ? 'in.l' : 'in.r', `b.${p.id}`]));
  if (outPort?.type === 'audio') {
    wires.push([`b.${outPort.id}`, 'out.l'], [`b.${outPort.id}`, 'out.r']);
  } else if (outPort) {
    // A control block: let it drive a gain so its output is used.
    nodes.push(['g', 'util.gain']);
    wires.push(['in.l', 'g.in'], [`b.${outPort.id}`, 'g.amount'], ['g.out', 'out.l'], ['g.out', 'out.r']);
  }
  return graph(def.type, nodes, wires);
}

export function blockCases(): Case[] {
  const cases: Case[] = [];
  for (const def of BLOCKS.values()) {
    cases.push({ name: `${def.type}-defaults`, graph: single(def, {}) });
    const b = bindingsFor(def);
    if (b.length) cases.push({ name: `${def.type}-bound`, graph: single(def, Object.fromEntries(b)) });
    for (const p of def.params.filter((x) => x.kind === 'enum')) {
      for (const o of p.options ?? []) {
        if (o.value === p.default) continue;
        cases.push({ name: `${def.type}-${p.id}-${o.value}`, graph: single(def, { [p.id]: c(o.value) }) });
      }
    }
    for (const p of def.params.filter((x) => x.kind === 'bool')) {
      cases.push({
        name: `${def.type}-${p.id}-${String(!p.default)}`,
        graph: single(def, { [p.id]: c(!p.default) }),
      });
    }
  }
  return cases;
}

export function multiCases(): Case[] {
  const chain = (n: number): Case => {
    const nodes: Spec[] = [['in', 'io.input']];
    const wires: Wire[] = [];
    let prev = 'in.l';
    for (let i = 0; i < n; i++) {
      const id = `g${String(i).padStart(2, '0')}`;
      nodes.push([id, 'util.gain', { amount: c(-1 - (i % 5)) }]);
      wires.push([prev, `${id}.in`]);
      prev = `${id}.out`;
    }
    nodes.push(['out', 'io.output']);
    wires.push([prev, 'out.l'], ['in.r', 'out.r']);
    return { name: `gain-chain-${n}`, graph: graph(`gain chain ${n}`, nodes, wires) };
  };
  return [
    {
      name: 'input-gain-output-pot',
      graph: graph(
        'gain with pot',
        [
          ['in', 'io.input'],
          ['pot', 'control.pot', { index: c(1) }],
          ['gain', 'util.gain'],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'gain.in'],
          ['pot.out', 'gain.amount'],
          ['gain.out', 'out.l'],
          ['gain.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'drive-filter-delay',
      graph: graph(
        'drive filter delay',
        [
          ['in', 'io.input'],
          ['drive', 'dyn.drive'],
          ['tone', 'filter.onepole', { freq: c(3000) }],
          ['dly', 'time.delay', { time: c(420), feedback: c(45) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'drive.in'],
          ['drive.out', 'tone.in'],
          ['tone.out', 'dly.in'],
          ['dly.out', 'out.l'],
          ['tone.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'chorus-tremolo-delay-3-lfos',
      graph: graph(
        'three lfos',
        [
          ['in', 'io.input'],
          ['cho', 'mod.chorus'],
          ['trem', 'mod.tremolo'],
          [
            'dly',
            'time.delay',
            {
              time: {
                kind: 'lfo',
                shape: 'sine',
                rateHz: 0.3,
                min: 200,
                max: 300,
                curve: 'linear',
                smoothingMs: 0,
                invert: false,
              },
            },
          ],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'cho.in'],
          ['cho.out', 'trem.in'],
          ['trem.out', 'dly.in'],
          ['dly.out', 'out.l'],
          ['trem.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'delay-feedback-loop',
      graph: graph(
        'feedback loop',
        [
          ['in', 'io.input'],
          ['mix', 'util.mixer', { mix: c(40) }],
          ['dly', 'time.delay', { time: c(300), feedback: c(0) }],
          ['lp', 'filter.onepole', { freq: c(1500) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'mix.dry'],
          ['lp.out', 'mix.wet'],
          ['mix.out', 'dly.in'],
          ['dly.out', 'lp.in'],
          ['mix.out', 'out.l'],
          ['mix.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'lfos-exhausted',
      graph: graph(
        'five lfos',
        [
          ['in', 'io.input'],
          ['t1', 'mod.tremolo'],
          ['t2', 'mod.tremolo', { rate: c(2) }],
          ['t3', 'mod.tremolo', { rate: c(3) }],
          ['t4', 'mod.tremolo', { rate: c(4) }],
          ['t5', 'mod.tremolo', { rate: c(6) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 't1.in'],
          ['t1.out', 't2.in'],
          ['t2.out', 't3.in'],
          ['t3.out', 't4.in'],
          ['t4.out', 't5.in'],
          ['t5.out', 'out.l'],
          ['t5.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'four-lfos-exactly',
      graph: graph(
        'four lfos',
        [
          ['in', 'io.input'],
          ['t1', 'mod.tremolo'],
          ['t2', 'mod.tremolo', { rate: c(2) }],
          ['cho', 'mod.chorus'],
          ['lfo', 'control.lfo', { waveform: c('cosine') }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 't1.in'],
          ['t1.out', 't2.in'],
          ['t2.out', 'cho.in'],
          ['lfo.out', 'cho.mix'],
          ['cho.out', 'out.l'],
          ['in.r', 'out.r'],
        ],
      ),
    },
    {
      name: 'delay-memory-overflow',
      graph: graph(
        'too much delay',
        [
          ['in', 'io.input'],
          ['d1', 'time.delay', { time: c(600) }],
          ['d2', 'time.delay', { time: c(600) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'd1.in'],
          ['d1.out', 'd2.in'],
          ['d2.out', 'out.l'],
          ['in.r', 'out.r'],
        ],
      ),
    },
    {
      name: 'delay-memory-full-but-fits',
      graph: graph(
        'delay fits',
        [
          ['in', 'io.input'],
          ['d1', 'time.delay', { time: c(600) }],
          ['d2', 'time.delay', { time: c(80) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'd1.in'],
          ['d1.out', 'd2.in'],
          ['d2.out', 'out.l'],
          ['in.r', 'out.r'],
        ],
      ),
    },
    chain(24),
    {
      name: 'parallel-filters-spill',
      graph: graph(
        'many filters',
        [
          ['in', 'io.input'],
          ...Array.from({ length: 18 }, (_, i): Spec => [
            `f${String(i).padStart(2, '0')}`,
            'filter.onepole',
            { freq: c(200 + 300 * i) },
          ]),
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'f00.in'],
          ...Array.from({ length: 17 }, (_, i): Wire => [
            `f${String(i).padStart(2, '0')}.out`,
            `f${String(i + 1).padStart(2, '0')}.in`,
          ]),
          ['f17.out', 'out.l'],
          ['in.r', 'out.r'],
        ],
      ),
    },
    {
      name: 'switch-toggle-tap-mixer',
      graph: graph(
        'switch and tap',
        [
          ['in', 'io.input'],
          ['sw', 'control.switch', { mode: c('toggle'), index: c(3) }],
          ['tap', 'control.tap'],
          ['dly', 'time.delay'],
          ['mix', 'util.mixer'],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'dly.in'],
          ['tap.out', 'dly.time'],
          ['in.l', 'mix.dry'],
          ['dly.out', 'mix.wet'],
          ['sw.out', 'mix.mix'],
          ['mix.out', 'out.l'],
          ['mix.out', 'out.r'],
        ],
      ),
    },
    {
      name: 'stereo-two-chorus',
      graph: graph(
        'two choruses',
        [
          ['in', 'io.input'],
          ['cl', 'mod.chorus', { depth: c(7) }],
          ['cr', 'mod.chorus', { rate: c(1.1), depth: c(9) }],
          ['out', 'io.output'],
        ],
        [
          ['in.l', 'cl.in'],
          ['in.r', 'cr.in'],
          ['cl.out', 'out.l'],
          ['cr.out', 'out.r'],
        ],
      ),
    },
  ];
}

/** A realistic pedal for throughput and regression tests: drive -> tone -> chorus -> delay -> mixer. */
const potB = (index: number, min: number, max: number): ParamBinding => ({
  kind: 'pot',
  index: index as 0,
  min,
  max,
  curve: 'linear',
  smoothingMs: 0,
  invert: false,
});

export function realisticPedal(): PatchGraph {
  return graph(
    'perf pedal',
    [
      ['in', 'io.input'],
      ['drive', 'dyn.drive', { drive: c(18), level: potB(0, -24, 0) }],
      ['tone', 'filter.onepole', { freq: potB(1, 500, 8000) }],
      ['cho', 'mod.chorus', { rate: c(0.8), mix: c(50) }],
      ['dly', 'time.delay', { time: potB(2, 50, 500), feedback: potB(3, 0, 70) }],
      ['mix', 'util.mixer', { mix: c(35) }],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'drive.in'],
      ['drive.out', 'tone.in'],
      ['tone.out', 'cho.in'],
      ['cho.out', 'dly.in'],
      ['cho.out', 'mix.dry'],
      ['dly.out', 'mix.wet'],
      ['mix.out', 'out.l'],
      ['mix.out', 'out.r'],
    ],
  );
}
