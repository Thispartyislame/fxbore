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

/** The smallest text drawn on a block, in CSS px at zoom 1 (port labels, settings, block id). */
export const SMALLEST_BLOCK_TEXT_PX = 12;
/** Text on blocks must render at least this big after "fit to view" (UI review: about 12 px). */
export const MIN_READABLE_TEXT_PX = 12;
/** "Fit all" and opening a patch never zoom out further than this, so block text stays readable. */
export const MIN_FIT_ZOOM = MIN_READABLE_TEXT_PX / SMALLEST_BLOCK_TEXT_PX;
/** ...nor zoom in further than this. */
export const MAX_FIT_ZOOM = 1.2;
/** Space around the blocks when they fit (a fraction of the view), and from the edge when they don't (px). */
export const FIT_PADDING = 0.3;
export const FIT_EDGE_PX = 32;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * Where "fit to view" puts the blocks: centred and zoomed to fit, but never below `MIN_FIT_ZOOM`. When they
 * don't fit at that zoom, the view starts at their left (and top) edge, where the signal starts (Input); the
 * rest is reached by scrolling or dragging the canvas.
 */
export function readableFit(bounds: Rect, width: number, height: number): Viewport {
  const fitZoom = Math.min(
    width / (1 + FIT_PADDING) / Math.max(bounds.width, 1),
    height / (1 + FIT_PADDING) / Math.max(bounds.height, 1),
  );
  const zoom = Math.max(MIN_FIT_ZOOM, Math.min(MAX_FIT_ZOOM, fitZoom));
  let x = width / 2 - (bounds.x + bounds.width / 2) * zoom;
  let y = height / 2 - (bounds.y + bounds.height / 2) * zoom;
  if (bounds.width * zoom + 2 * FIT_EDGE_PX > width) x = FIT_EDGE_PX - bounds.x * zoom;
  if (bounds.height * zoom + 2 * FIT_EDGE_PX > height) y = FIT_EDGE_PX - bounds.y * zoom;
  return { x, y, zoom };
}

/** Size assumed for a block not drawn yet, and the space kept around blocks (flow units). */
const NEW_BLOCK = { width: 200, height: 120 };
const BLOCK_GAP = 24;

type Placed = { position: { x: number; y: number }; measured?: { width?: number; height?: number } };

/** The first spot from (x, y) going right, in steps of `step`, where a new block overlaps no block. */
export function freeSpot(
  nodes: readonly Placed[],
  x: number,
  y: number,
  step: number,
): { x: number; y: number } {
  const hits = (px: number) =>
    nodes.some((n) => {
      const w = n.measured?.width ?? NEW_BLOCK.width;
      const h = n.measured?.height ?? NEW_BLOCK.height;
      return (
        px < n.position.x + w + BLOCK_GAP &&
        px + NEW_BLOCK.width + BLOCK_GAP > n.position.x &&
        y < n.position.y + h + BLOCK_GAP &&
        y + NEW_BLOCK.height + BLOCK_GAP > n.position.y
      );
    });
  let px = x;
  for (let i = 0; i < 200 && hits(px); i++) px += step;
  return { x: px, y };
}
