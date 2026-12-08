/**
 * Example pedals ("recipes", brief §4.6), Orchestrator-owned. Finished, commented patches a user opens and changes.
 * Files are written with the real `saveProject`; test/recipes.test.ts fails if disk and generator differ
 * (regenerate with WRITE_RECIPES=1 pnpm vitest run --project @fxstudio/content).
 */
import type { GraphNode, ParamBinding } from '@fxstudio/contracts';
import { BLOCKS, boundRange } from '@fxstudio/blocks';
import { edge, node, project } from './patches.ts';

type PotIndex = 0 | 1 | 2 | 3 | 4 | 5;
type SwitchIndex = 0 | 1 | 2 | 3 | 4;

function param(type: string, id: string) {
  const p = BLOCKS.get(type)?.params.find((q) => q.id === id);
  if (!p) throw new Error(`${type} has no param ${id}`);
  return p;
}

/** A pot on a setting, over the setting's whole bound range unless given (what the editor's menu makes). */
function pot(
  n: GraphNode,
  id: string,
  index: PotIndex,
  shape: Partial<{ min: number; max: number; curve: 'linear' | 'log' | 'antilog' }> = {},
) {
  const r = boundRange(n.type, param(n.type, id));
  const b: ParamBinding = {
    kind: 'pot',
    index,
    min: shape.min ?? r.min,
    max: shape.max ?? r.max,
    curve: shape.curve ?? 'linear',
    smoothingMs: 10,
    invert: false,
  };
  n.params[id] = b;
}

/** A switch on a setting: two values for a number, two option indices for a choice (ADR-019). */
function sw(n: GraphNode, id: string, index: SwitchIndex, off: number | string, on: number | string) {
  const p = param(n.type, id);
  const ix = (v: number | string) => {
    if (typeof v === 'number') return v;
    const i = p.options?.findIndex((o) => o.value === v) ?? -1;
    if (i < 0) throw new Error(`${n.type}.${id} has no option ${v}`);
    return i;
  };
  n.params[id] = { kind: 'switch', index, off: ix(off), on: ix(on) };
}

/**
 * Awkward Teen Phase (Steve's design): a phaser, then a hard square tremolo that a toggle switches in.
 * The footswitch (the pedal's own bypass) turns the whole effect on and off.
 *   Pot 1 phaser speed · Pot 2 phaser depth · Pot 3 tremolo speed · Pot 4 tremolo depth · Pot 5 phaser feedback
 *   Switch 1 tremolo on/off · Switch 2 phaser slow/fast (×4) · Switch 3 phaser 4 or 8 stages
 */
function awkwardTeenPhase(): string {
  const phaser = node('phaser', 'mod.phaser', 384, 0, { stages: '4' });
  pot(phaser, 'rate', 0, { min: 0.05, max: 5, curve: 'log' });
  pot(phaser, 'depth', 1);
  pot(phaser, 'feedback', 4);
  sw(phaser, 'stages', 2, '4', '8');
  sw(phaser, 'range', 1, 'normal', 'fast');

  // Hard on/off square, full depth at the top of Pot 4.
  const trem = node('trem', 'mod.tremolo', 768, 160, { shape: 'square', depth: 100 });
  pot(trem, 'rate', 2, { min: 1, max: 15, curve: 'log' });
  pot(trem, 'depth', 3);

  // The mixer is the tremolo's on/off: Switch 1 off = only the phaser (dry), on = only the tremolo (wet).
  const mix = node('mix', 'util.mixer', 1152, 0);
  sw(mix, 'mix', 0, 0, 100);

  return project(
    'awkward-teen-phase',
    'Awkward Teen Phase',
    [node('in', 'io.input', 0, 0), phaser, trem, mix, node('out', 'io.output', 1536, 0)],
    [
      edge('in', 'l', 'phaser', 'in'),
      { id: 'phaser-dry', from: { node: 'phaser', port: 'out' }, to: { node: 'mix', port: 'dry' } },
      edge('phaser', 'out', 'trem', 'in'),
      { id: 'trem-wet', from: { node: 'trem', port: 'out' }, to: { node: 'mix', port: 'wet' } },
      edge('mix', 'out', 'out', 'l'),
      edge('mix', 'out', 'out', 'r'),
    ],
  );
}

export const RECIPES: Record<string, string> = {
  'awkward-teen-phase.fxstudio': awkwardTeenPhase(),
};
