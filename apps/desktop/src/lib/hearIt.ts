/**
 * "Hear it" (brief §4.6): a one-click before/after demo of one block. The demo is a real patch,
 * Input -> [the block] -> Output, compiled and run on the emulator like any other patch.
 *
 * Blocks that don't process sound themselves (knobs, LFOs, tap tempo) are heard through a Gain block whose
 * Amount they control, so you hear what they do to a volume. Blocks with no sensible demo say why instead.
 */
import type { AudioSource, BlockDef, GraphNode, NodeId, PatchGraph, PortRef } from '@fxstudio/contracts';
import { blocks, connectPorts, createGraph, portsOf, validateEdge } from '../services.ts';
import { DEFAULT_CLIP, isClip } from './sources.ts';

export type ParamValues = Record<string, number | string | boolean>;

/** Which settings the demo plays the block with. */
export type DemoSettings = 'demo' | 'mine';

export const DEMO_IDS = { input: 'demo-in', block: 'demo-block', output: 'demo-out', carrier: 'demo-gain' };

export type DemoPatch =
  | {
      ok: true;
      graph: PatchGraph;
      via: 'audio' | 'gain';
      /** The block has separate left and right outputs, wired to the left and right speakers. */
      stereo: boolean;
    }
  | { ok: false; reason: string };

/**
 * A block's sound outputs as [left, right] when it has two (ping-pong, pan): the ports named `l` and `r` if
 * present, else the first two in order. Null for a mono block.
 */
export function stereoOutputs(def: BlockDef): [string, string] | null {
  const outs = def.outputs.filter((p) => p.type === 'audio');
  if (outs.length < 2) return null;
  const l = outs.find((p) => p.id === 'l') ?? outs[0]!;
  const r = outs.find((p) => p.id === 'r') ?? outs.find((p) => p !== l)!;
  return [l.id, r.id];
}

function nodeOf(id: NodeId, def: BlockDef, values: ParamValues, x: number): GraphNode {
  const params: GraphNode['params'] = {};
  for (const p of def.params) {
    const v = values[p.id];
    params[p.id] = { kind: 'const', value: v !== undefined ? v : p.default };
  }
  return { id, type: def.type, typeVersion: def.version, position: { x, y: 0 }, params };
}

/**
 * The settings to play: the block's defaults, overridden by the block author's suggested demo settings
 * (`docs.hearIt.params`) or, with `'mine'`, by the constant settings of the block on the canvas.
 */
export function demoParams(def: BlockDef, settings: DemoSettings, node?: GraphNode): ParamValues {
  const out: ParamValues = {};
  for (const p of def.params) out[p.id] = p.default;
  if (settings === 'demo') Object.assign(out, def.docs.hearIt.params ?? {});
  else if (node) {
    for (const p of def.params) {
      const b = node.params[p.id];
      if (b?.kind === 'const') out[p.id] = b.value;
    }
  }
  return out;
}

/** Build Input -> [block] -> Output (or Input -> Gain(Amount <- block) -> Output). Pure and deterministic. */
export function buildDemoPatch(def: BlockDef, values: ParamValues, sampleRate = 48000): DemoPatch {
  if (def.type === 'io.input' || def.type === 'io.output') {
    return {
      ok: false,
      reason:
        'Input and Output are part of every patch. With nothing between them you hear your sound unchanged, so there is no before and after to compare.',
    };
  }
  const input = blocks.get('io.input');
  const output = blocks.get('io.output');
  const gain = blocks.get('util.gain');
  if (!input || !output || !gain) return { ok: false, reason: 'The Input, Output or Gain block is missing.' };

  let g: PatchGraph = createGraph('hear-it', `Hear it: ${def.title}`);
  g = { ...g, globals: { ...g.globals, sampleRate } };
  const add = (n: GraphNode) => {
    g = { ...g, nodes: [...g.nodes, n] };
  };
  const wire = (from: PortRef, to: PortRef): boolean => {
    if (validateEdge(g, from, to)) return false;
    g = connectPorts(g, from, to, blocks);
    return true;
  };
  add(nodeOf(DEMO_IDS.input, input, {}, 0));
  add(nodeOf(DEMO_IDS.output, output, {}, 600));
  add(nodeOf(DEMO_IDS.block, def, values, 300));

  const audioIns = def.inputs.filter((p) => p.type === 'audio');
  const audioOut = def.outputs.find((p) => p.type === 'audio');
  const inL = { node: DEMO_IDS.input, port: 'l' };
  const toOut = (from: PortRef) =>
    wire(from, { node: DEMO_IDS.output, port: 'l' }) && wire(from, { node: DEMO_IDS.output, port: 'r' });

  if (audioIns.length > 0 && audioOut) {
    // A sound block: the guitar goes into every sound input. A mono block's output goes to both speakers; a
    // stereo block's left and right outputs go to the left and right speakers, so you hear it move.
    for (const p of audioIns) {
      if (!wire(inL, { node: DEMO_IDS.block, port: p.id }))
        return { ok: false, reason: `Couldn't connect the sound to this block's ${p.label} input.` };
    }
    const lr = stereoOutputs(def);
    const wired = lr
      ? wire({ node: DEMO_IDS.block, port: lr[0] }, { node: DEMO_IDS.output, port: 'l' }) &&
        wire({ node: DEMO_IDS.block, port: lr[1] }, { node: DEMO_IDS.output, port: 'r' })
      : toOut({ node: DEMO_IDS.block, port: audioOut.id });
    if (!wired) return { ok: false, reason: "Couldn't connect this block's output to the speakers." };
    return { ok: true, graph: g, via: 'audio', stereo: lr !== null };
  }

  // A control block: hear it move the volume of a Gain block.
  const ctlOut = def.outputs.find((p) => p.type === 'control');
  const amount = portsOf(undefined, gain).inputs.find((p) => p.id === 'amount');
  if (ctlOut && amount) {
    add(nodeOf(DEMO_IDS.carrier, gain, {}, 300));
    g = {
      ...g,
      nodes: g.nodes.map((n) => (n.id === DEMO_IDS.block ? { ...n, position: { x: 300, y: 200 } } : n)),
    };
    if (
      wire(inL, { node: DEMO_IDS.carrier, port: 'in' }) &&
      toOut({ node: DEMO_IDS.carrier, port: 'out' }) &&
      wire({ node: DEMO_IDS.block, port: ctlOut.id }, { node: DEMO_IDS.carrier, port: 'amount' })
    )
      return { ok: true, graph: g, via: 'gain', stereo: false };
  }
  if (def.inputs.length === 0 && def.outputs.length === 0)
    return {
      ok: false,
      reason:
        "This block doesn't make or change sound: it turns one of the pedal's lights on and off. Add it to your patch and watch that light on the pedal panel while the sound plays.",
    };
  return {
    ok: false,
    reason:
      "This block doesn't change the sound by itself: it gives an on/off signal to other blocks. Wire it into a block to hear what it does.",
  };
}

/**
 * The sound the demo plays into the block: the block's own suggested clip (`docs.hearIt.source`) when it is
 * one of the built-in clips, else the default guitar riff.
 */
export function demoSourceKey(def: BlockDef): string {
  const id = def.docs.hearIt.source;
  return `clip:${isClip(id) ? id : DEFAULT_CLIP}`;
}

/** Played instead if the chosen sound can't be played. */
export const FALLBACK_SOURCE: AudioSource = { kind: 'test', signal: 'sine' };
