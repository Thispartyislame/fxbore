import type {
  BindingShape,
  BlockDef,
  GraphEdge,
  GraphNode,
  ParamBinding,
  ParamDef,
  PatchGraph,
  PortDef,
  PortRef,
} from '@fxstudio/contracts';
import { boundRange } from '@fxstudio/blocks';

/**
 * ADR-011: every `bindable` number param is also a control input port with the same id.
 * Wiring into such a port stores `params[id] = { kind: 'wire', from, ...shape }` (no edge); unwiring restores
 * the constant that was there before.
 */

/** A wire binding that remembers the constant it replaced, so unwiring can put it back. */
export type WireBinding = Extract<ParamBinding, { kind: 'wire' }> & {
  /** Constant value before the wire was connected. Extra field, JSON-safe; proposed for the contract. */
  restore?: number | string | boolean;
};

/**
 * Bindable number params, and (since every setting became bindable, packages/blocks/BINDABILITY.md) bindable
 * choices (enum, bool): a control wired into a choice picks the option by zones.
 */
export function isParamPort(p: ParamDef): boolean {
  return p.bindable;
}

/** Ports drawn on a node: the def's audio/control/logic inputs, then one control input per bindable param. */
export function portsOf(
  _node: GraphNode | undefined,
  def: BlockDef,
): { inputs: PortDef[]; outputs: PortDef[] } {
  const ids = new Set(def.inputs.map((p) => p.id));
  const paramPorts: PortDef[] = def.params
    .filter((p) => isParamPort(p) && !ids.has(p.id))
    .map((p) => ({ id: p.id, label: p.label, type: 'control', optional: true }));
  return { inputs: [...def.inputs, ...paramPorts], outputs: def.outputs };
}

/** The param behind an input port id, if that port is a param port. */
export function paramPort(def: BlockDef, port: string): ParamDef | undefined {
  if (def.inputs.some((p) => p.id === port)) return undefined;
  const p = def.params.find((x) => x.id === port);
  return p && isParamPort(p) ? p : undefined;
}

/**
 * Default shape for a new wire into a param: the full param range, straight line (`boundRange`).
 * Ratio-dB params (cut-only levels) stop at 0 dB, because a bound ratio can't go above unity; dB-level params
 * (boosts such as Makeup or Gain) and choices (option 0 .. last) use their whole range. `type` is the block type, needed
 * to tell dB-level params apart; without it a dB param is treated as a ratio.
 */
export function defaultShape(p: ParamDef, type = ''): BindingShape {
  const { min, max } = boundRange(type, p);
  return { min, max, curve: 'linear', smoothingMs: 0, invert: false };
}

export function wireBinding(
  from: PortRef,
  p: ParamDef,
  previous: ParamBinding | undefined,
  type = '',
): WireBinding {
  const b: WireBinding = {
    kind: 'wire',
    from: { node: from.node, port: from.port },
    ...defaultShape(p, type),
  };
  if (previous?.kind === 'const') b.restore = previous.value;
  else if (previous?.kind === 'wire' && (previous as WireBinding).restore !== undefined) {
    b.restore = (previous as WireBinding).restore;
  }
  return b;
}

/** What a param goes back to when its wire is removed. `undefined` = drop it (block default applies). */
export function unwiredBinding(b: ParamBinding): ParamBinding | undefined {
  const r = (b as WireBinding).restore;
  return r === undefined ? undefined : { kind: 'const', value: r };
}

export function edgeIdFor(from: PortRef, to: PortRef): string {
  return `${from.node}.${from.port}->${to.node}.${to.port}`;
}

/**
 * Every wire the canvas should draw: stored edges plus one virtual edge per `wire` binding
 * (id `edgeIdFor(from, {node, port: paramId})`). Deterministic order: stored edges, then by node and param id.
 */
export function edgesOf(g: PatchGraph): GraphEdge[] {
  const out: GraphEdge[] = g.edges.map((e) => ({ id: e.id, from: { ...e.from }, to: { ...e.to } }));
  const nodes = [...g.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const n of nodes) {
    for (const key of Object.keys(n.params).sort()) {
      const b = n.params[key]!;
      if (b.kind !== 'wire') continue;
      const to = { node: n.id, port: key };
      out.push({ id: edgeIdFor(b.from, to), from: { ...b.from }, to });
    }
  }
  return out;
}
