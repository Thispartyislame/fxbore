import { describe, expect, it } from 'vitest';
import { connect } from '@fxstudio/graph';
import {
  PLAYER_PAYLOAD_VERSION,
  type ControlState,
  type GraphNode,
  type ParamBinding,
  type PatchGraph,
} from '@fxstudio/contracts';
import { toolchain } from '@fxstudio/fxcore-core';
import { asmText, blocks, compilePatch, exportFiles, imageFromHex, loadProject } from '../services.ts';
import { buildDemoPatch, DEMO_IDS, demoParams } from './hearIt.ts';
import { recipeById, recipeProjectText } from './recipes.ts';
import {
  buildPlayerPayload,
  cleanNotes,
  controlName,
  defaultControlLabels,
  graphControlLabels,
  NOTES_MAX,
  parseControlName,
  playerFileBase,
  usesTap,
  whyCantSend,
} from './playerPayload.ts';

const shape = { curve: 'linear', min: 0, max: 100, invert: false, smoothingMs: 10 } as const;
const pot = (index: 0 | 1 | 2 | 3 | 4 | 5): ParamBinding => ({ kind: 'pot', index, ...shape });

function demo(type: string): PatchGraph {
  const def = blocks.get(type)!;
  const d = buildDemoPatch(def, demoParams(def, 'demo'));
  if (!d.ok) throw new Error(d.reason);
  return d.graph;
}

function withParams(g: PatchGraph, id: string, params: Record<string, ParamBinding>): PatchGraph {
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, ...params } } : n)),
  };
}

const controls = (): ControlState => ({
  pots: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
  switches: [true, false, true, false, false],
  tap: true,
  enabled: false,
});

function awkward() {
  const r = recipeById('awkward-teen-phase')!;
  const graph = loadProject(recipeProjectText(r)!).project.patch;
  return { r, graph, compiled: compilePatch(graph) };
}

describe('Send to a client: the player payload (ADR-027)', () => {
  it('programHex is byte-for-byte what Export .hex writes, and reads back to the same program', () => {
    for (const g of [demo('mod.tremolo'), demo('time.delay'), awkward().graph]) {
      const compiled = compilePatch(g);
      const p = buildPlayerPayload({
        graph: g,
        compiled,
        controls: controls(),
        title: 'x',
        notes: '',
        labels: [],
      })!;
      expect(p).not.toBeNull();
      expect(p.programHex).toBe(exportFiles(compiled)!.hex);
      expect(p.programHex).toBe(toolchain.toHex(compiled.image!));
      expect(p.digest).toBe(compiled.image!.digest);
      expect(imageFromHex(p.programHex).digest).toBe(p.digest);
      expect(p.digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('fills in the version, title, time and the patch sample rate', () => {
    const g = { ...demo('mod.tremolo'), globals: { ...demo('mod.tremolo').globals, sampleRate: 44100 } };
    const now = new Date('2026-12-09T10:11:12.000Z');
    const p = buildPlayerPayload({
      graph: g,
      compiled: compilePatch(g),
      controls: controls(),
      title: '  Big   Wobble  ',
      notes: '',
      labels: [],
      now,
    })!;
    expect(p.playerVersion).toBe(PLAYER_PAYLOAD_VERSION);
    expect(p.title).toBe('Big Wobble');
    expect(p.exportedAt).toBe('2026-12-09T10:11:12.000Z');
    expect(p.sampleRate).toBe(44100);
    // An empty title falls back to the patch name.
    const q = buildPlayerPayload({
      graph: g,
      compiled: compilePatch(g),
      controls: controls(),
      title: '   ',
      notes: '',
      labels: [],
    })!;
    expect(q.title).toBe(g.globals.programName);
  });

  it("copies the pedal's current controls, with tap up", () => {
    const g = demo('mod.tremolo');
    const c = controls();
    const p = buildPlayerPayload({
      graph: g,
      compiled: compilePatch(g),
      controls: c,
      title: 't',
      notes: '',
      labels: [],
    })!;
    expect(p.initialControls).toEqual({ ...c, tap: false });
    // A copy: changing the pedal later doesn't change the payload.
    c.pots[0] = 0.99;
    c.switches[1] = true;
    expect(p.initialControls.pots[0]).toBe(0.1);
    expect(p.initialControls.switches[1]).toBe(false);
  });

  it('keeps notes as plain text: markup stays literal, line breaks kept, control characters dropped, capped', () => {
    expect(cleanNotes('  <b>Listen</b> for the <script>alert(1)</script> swirl\r\nat noon.\u0007  ')).toBe(
      '<b>Listen</b> for the <script>alert(1)</script> swirl\nat noon.',
    );
    expect(cleanNotes('a\tb')).toBe('a\tb');
    expect(cleanNotes('x'.repeat(NOTES_MAX + 50))).toHaveLength(NOTES_MAX);
    const g = demo('mod.tremolo');
    const p = buildPlayerPayload({
      graph: g,
      compiled: compilePatch(g),
      controls: controls(),
      title: 't',
      notes: 'Turn Pot 1 & listen <here>',
      labels: [],
    })!;
    expect(p.notes).toBe('Turn Pot 1 & listen <here>');
  });

  it('Awkward Teen Phase: the 9 rows of its recipe (Pot 1-5, Switch 1-3, Footswitch)', () => {
    const { r, graph, compiled } = awkward();
    const labels = defaultControlLabels(graph, compiled, r);
    expect(labels.map((l) => controlName(l.control))).toEqual([
      'Pot 1',
      'Pot 2',
      'Pot 3',
      'Pot 4',
      'Pot 5',
      'Switch 1',
      'Switch 2',
      'Switch 3',
      'Footswitch',
    ]);
    expect(labels[0]).toEqual({ control: { kind: 'pot', index: 0 }, label: 'Phaser speed' });
    expect(labels[5]).toEqual({ control: { kind: 'switch', index: 0 }, label: 'Tremolo on or off' });
    expect(labels[8]).toEqual({ control: { kind: 'footswitch' }, label: 'The whole effect on or off' });
    const p = buildPlayerPayload({
      graph,
      compiled,
      controls: controls(),
      title: r.title,
      notes: '',
      labels,
    })!;
    expect(p.controls).toEqual(labels);
    expect(p.title).toBe('Awkward Teen Phase');
  });

  it('Awkward Teen Phase without its recipe: labels from the graph, the way the Simulator titles say it', () => {
    const { graph, compiled } = awkward();
    const labels = defaultControlLabels(graph, compiled);
    expect(labels.map((l) => [controlName(l.control), l.label])).toEqual([
      ['Pot 1', 'Phaser: Speed'],
      ['Pot 2', 'Phaser: Depth'],
      ['Pot 3', 'Tremolo: Speed'],
      ['Pot 4', 'Tremolo: Depth'],
      ['Pot 5', 'Phaser: Feedback'],
      ['Switch 1', 'Dry/Wet Mixer: Mix'],
      ['Switch 2', 'Phaser: Speed range'],
      ['Switch 3', 'Phaser: Stages'],
      ['Footswitch', 'Effect on/off'],
    ]);
  });

  it('a hand-built graph: bound settings, a Pot block wired into a setting, and unused controls left out', () => {
    let g = demo('time.delay');
    g = withParams(g, DEMO_IDS.block, { time: pot(2) });
    g = { ...g, nodes: [...g.nodes, potBlock('knob', 5), potBlock('named', 4, 'Tone')] };
    g = connect(g, { node: 'knob', port: 'out' }, { node: DEMO_IDS.block, port: 'feedback' }, blocks);
    const compiled = compilePatch(g);
    expect(compiled.image).not.toBeNull();
    const labels = graphControlLabels(g, asmText(compiled.asm));
    expect(labels).toEqual([
      { control: { kind: 'pot', index: 2 }, label: 'Delay: Time' },
      { control: { kind: 'pot', index: 3 }, label: 'Tone' },
      { control: { kind: 'pot', index: 4 }, label: 'Delay: Feedback' },
      { control: { kind: 'footswitch' }, label: 'Effect on/off' },
    ]);
  });

  it('includes tap only when the patch uses it', () => {
    const plain = demo('time.delay');
    expect(usesTap(plain, asmText(compilePatch(plain).asm))).toBe(false);
    expect(
      graphControlLabels(plain, asmText(compilePatch(plain).asm)).some((l) => l.control.kind === 'tap'),
    ).toBe(false);

    const tapped = withParams(plain, DEMO_IDS.block, { time: { kind: 'tap', ...shape, min: 50, max: 1000 } });
    const compiled = compilePatch(tapped);
    expect(compiled.image).not.toBeNull();
    expect(usesTap(tapped, asmText(compiled.asm))).toBe(true);
    const labels = graphControlLabels(tapped, asmText(compiled.asm));
    expect(labels.at(-2)).toEqual({ control: { kind: 'tap' }, label: 'Tap tempo: Delay: Time' });
    expect(labels.at(-1)!.control.kind).toBe('footswitch');

    // A program that reads the tap tempo some other way (e.g. a light blinking with it) counts too.
    expect(usesTap(plain, 'cpy_cs r0, TAPTEMPO\n')).toBe(true);
  });

  it('edited labels: empty ones are dropped (shown unused), text tidied, kept in pedal order', () => {
    const g = demo('mod.tremolo');
    const p = buildPlayerPayload({
      graph: g,
      compiled: compilePatch(g),
      controls: controls(),
      title: 't',
      notes: '',
      labels: [
        { control: { kind: 'footswitch' }, label: 'On/off' },
        { control: { kind: 'switch', index: 1 }, label: '   ' },
        { control: { kind: 'pot', index: 3 }, label: ' Speed\n(fast)  ' },
        { control: { kind: 'pot', index: 0 }, label: 'Depth' },
      ],
    })!;
    expect(p.controls).toEqual([
      { control: { kind: 'pot', index: 0 }, label: 'Depth' },
      { control: { kind: 'pot', index: 3 }, label: 'Speed (fast)' },
      { control: { kind: 'footswitch' }, label: 'On/off' },
    ]);
  });

  it('usesLeds follows the generated code', () => {
    const g = demo('mod.tremolo');
    const compiled = compilePatch(g);
    const p = buildPlayerPayload({
      graph: g,
      compiled,
      controls: controls(),
      title: 't',
      notes: '',
      labels: [],
    })!;
    expect(p.usesLeds).toBe(/^\s*set\s+user[01]\b/im.test(asmText(compiled.asm)));
    const led = { ...g, nodes: [...g.nodes, blockNode('output.led', 'light')] };
    const lc = compilePatch(led);
    expect(lc.image).not.toBeNull();
    expect(
      buildPlayerPayload({
        graph: led,
        compiled: lc,
        controls: controls(),
        title: 't',
        notes: '',
        labels: [],
      })!.usesLeds,
    ).toBe(true);
  });

  it('refuses a patch that cannot be built, and says why', () => {
    const g = demo('mod.tremolo');
    const one = g.nodes.find((n) => n.type === 'mod.tremolo')!;
    const broken = { ...g, nodes: [...g.nodes, ...[1, 2, 3, 4].map((k) => ({ ...one, id: `t${k}` }))] };
    const compiled = compilePatch(broken);
    expect(compiled.image).toBeNull();
    expect(whyCantSend(compiled)).toMatch(/Fix the problems/);
    expect(
      buildPlayerPayload({
        graph: broken,
        compiled,
        controls: controls(),
        title: 't',
        notes: '',
        labels: [],
      }),
    ).toBeNull();
    expect(whyCantSend(compilePatch(g))).toBeNull();
  });

  it('pressSwitches (ADR-029): switches a toggle-mode Switch block reads; they start up', () => {
    const plain = demo('mod.tremolo');
    const base = { graph: plain, compiled: compilePatch(plain), title: 't', notes: '', labels: [] };
    const none = buildPlayerPayload({ ...base, controls: controls() })!;
    expect(none.pressSwitches).toBeUndefined();
    expect(none.initialControls.switches).toEqual([true, false, true, false, false]);

    // A toggle on Switch 3 (index 2) and a momentary on Switch 1: only Switch 3 becomes a press button.
    const g = {
      ...plain,
      nodes: [...plain.nodes, switchBlock('t', 3, 'toggle'), switchBlock('m', 1, 'momentary')],
    };
    const compiled = compilePatch(g);
    expect(compiled.image).not.toBeNull();
    const p = buildPlayerPayload({ ...base, graph: g, compiled, controls: controls() })!;
    expect(p.pressSwitches).toEqual([2]);
    // Switch 3 was latched on in the app: the press button starts up, so the toggle starts off.
    expect(p.initialControls.switches).toEqual([true, false, false, false, false]);
  });

  it('file name: "<name> - test player", safe on Windows and macOS', () => {
    expect(playerFileBase('Awkward Teen Phase')).toBe('Awkward Teen Phase - test player');
    expect(playerFileBase(' My: "best"/pedal?* ')).toBe('My bestpedal - test player');
    expect(playerFileBase('..')).toBe('My pedal - test player');
    expect(playerFileBase('')).toBe('My pedal - test player');
  });

  it('reads the control names recipes use', () => {
    expect(parseControlName('Pot 6')).toEqual({ kind: 'pot', index: 5 });
    expect(parseControlName('switch 2')).toEqual({ kind: 'switch', index: 1 });
    expect(parseControlName('Footswitch')).toEqual({ kind: 'footswitch' });
    expect(parseControlName('Tap')).toEqual({ kind: 'tap' });
    expect(parseControlName('Pot 7')).toBeNull();
    expect(parseControlName('Knob')).toBeNull();
  });
});

function blockNode(type: string, id: string, label?: string): GraphNode {
  const def = blocks.get(type)!;
  const params: Record<string, ParamBinding> = {};
  for (const p of def.params) params[p.id] = { kind: 'const', value: p.default as number | string | boolean };
  return {
    id,
    type,
    typeVersion: def.version,
    position: { x: 0, y: 0 },
    params,
    ...(label ? { label } : {}),
  };
}

function potBlock(id: string, number: number, label?: string): GraphNode {
  const n = blockNode('control.pot', id, label);
  return { ...n, params: { ...n.params, index: { kind: 'const', value: number } } };
}

function switchBlock(id: string, number: number, mode: 'toggle' | 'momentary'): GraphNode {
  const n = blockNode('control.switch', id);
  return {
    ...n,
    params: { ...n.params, index: { kind: 'const', value: number }, mode: { kind: 'const', value: mode } },
  };
}
