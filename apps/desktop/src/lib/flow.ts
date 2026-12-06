/** Pure mapping between the contract PatchGraph and React Flow's node/edge shapes. */
import type { Edge, Node } from '@xyflow/react';
import type { BlockDef, BlockType, GraphNode, PatchGraph, PortRef, PortType } from '@fxstudio/contracts';
import { edgesOf, portsOf } from '@fxstudio/graph';
import type { Selection } from '../store/patchStore.ts';

export type BlockNodeData = { node: GraphNode; def: BlockDef | undefined };
export type BlockFlowNode = Node<BlockNodeData, 'block'>;

/** Handles get a direction prefix so an input and an output may share a port id. */
export const inHandle = (port: string) => `in:${port}`;
export const outHandle = (port: string) => `out:${port}`;
export const portFromHandle = (handle: string | null | undefined): string | null =>
  handle ? handle.replace(/^(in|out):/, '') : null;

export function toFlowNodes(
  g: PatchGraph,
  defs: ReadonlyMap<BlockType, BlockDef>,
  selection: Selection,
  prev?: ReadonlyMap<string, BlockFlowNode>,
): BlockFlowNode[] {
  const sel = new Set(selection.nodes);
  return g.nodes.map((n) => {
    const old = prev?.get(n.id);
    const node: BlockFlowNode = {
      id: n.id,
      type: 'block',
      position: { x: n.position.x, y: n.position.y },
      data: { node: n, def: defs.get(n.type) },
      selected: sel.has(n.id),
    };
    // Keep React Flow's measurements so it doesn't re-measure every render.
    if (old?.measured) node.measured = old.measured;
    return node;
  });
}

export function portType(
  g: PatchGraph,
  defs: ReadonlyMap<BlockType, BlockDef>,
  ref: PortRef,
  dir: 'in' | 'out',
): PortType | undefined {
  const n = g.nodes.find((x) => x.id === ref.node);
  const def = n && defs.get(n.type);
  if (!def) return undefined;
  const ports = portsOf(n, def);
  return (dir === 'in' ? ports.inputs : ports.outputs).find((p) => p.id === ref.port)?.type;
}

export function toFlowEdges(
  g: PatchGraph,
  defs: ReadonlyMap<BlockType, BlockDef>,
  selection: Selection,
): Edge[] {
  const sel = new Set(selection.edges);
  // Stored edges plus param wires (ADR-011), which live as `wire` bindings on the target node.
  return edgesOf(g).map((e) => ({
    id: e.id,
    source: e.from.node,
    sourceHandle: outHandle(e.from.port),
    target: e.to.node,
    targetHandle: inHandle(e.to.port),
    selected: sel.has(e.id),
    className: `wire wire-${portType(g, defs, e.from, 'out') ?? 'audio'}`,
  }));
}
