import type { BlockDef, BlockType, PatchGraph, PortType } from '@fxstudio/contracts';

export type BlockDefs = ReadonlyMap<BlockType, BlockDef>;

/**
 * Does this block hold its input back by at least one sample, so a feedback loop through it is safe?
 * Declared explicitly with `BlockDef.breaksCycles` (ADR-009).
 */
export function isDelayElement(def: BlockDef | undefined): boolean {
  return def?.breaksCycles === true;
}

/** Plain-language names for port types. */
export const PORT_TYPE_WORDS: Record<PortType, string> = {
  audio: 'sound',
  control: 'knob',
  logic: 'on/off',
};

export function blockTitle(g: PatchGraph, defs: BlockDefs, nodeId: string): string {
  const node = g.nodes.find((n) => n.id === nodeId);
  if (!node) return `"${nodeId}"`;
  if (node.label) return `"${node.label}"`;
  const def = defs.get(node.type);
  return def ? `the ${def.title} block` : `the "${node.type}" block`;
}

/** Edges plus `wire` bindings, as from-node -> to-node dependency pairs. */
export function dependencyPairs(g: PatchGraph): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const e of g.edges) pairs.push([e.from.node, e.to.node]);
  for (const n of g.nodes) {
    for (const key of Object.keys(n.params).sort()) {
      const b = n.params[key]!;
      if (b.kind === 'wire') pairs.push([b.from.node, n.id]);
    }
  }
  return pairs;
}

/** Deterministic string compare (no locale). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
