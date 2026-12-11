import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ViewportPortal,
  ReactFlow,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type FinalConnectionState,
  type IsValidConnection,
  type NodeChange,
  type OnConnectEnd,
  type OnNodeDrag,
} from '@xyflow/react';
import type { PortRef } from '@fxstudio/contracts';
import { blocks, validateEdge } from '../services.ts';
import { patchStore, usePatch } from '../store/index.ts';
import { useNotice } from '../store/notice.ts';
import { portFromHandle, readableFit, toFlowEdges, toFlowNodes, type BlockFlowNode } from '../lib/flow.ts';
import { BlockNode } from './BlockNode.tsx';
import { useLesson } from '../lessons/index.ts';
import { modalOpen } from '../lib/modal.ts';
import { useUi } from '../store/ui.ts';

function GhostBlock() {
  const ghost = useLesson((s) => s.ghost);
  const count = usePatch((s) => (ghost ? s.graph.nodes.filter((n) => n.type === ghost.type).length : 0));
  if (!ghost || count > ghost.baseCount) return null;
  const title = blocks.get(ghost.type)?.title ?? ghost.type;
  return (
    <ViewportPortal>
      <div
        className="ghost-block"
        data-testid="ghost-block"
        style={{ transform: `translate(${ghost.position.x}px, ${ghost.position.y}px)` }}
      >
        Drop <strong>{title}</strong> here
      </div>
    </ViewportPortal>
  );
}

export const GRID = 16;
/** The overview map's size: small, so it never covers much of the canvas (it was 200 x 150). */
export const MINIMAP = { width: 140, height: 90 } as const;
export const BLOCK_MIME = 'application/x-fxstudio-block';
const nodeTypes = { block: BlockNode };

function refs(c: Connection | Edge): { from: PortRef; to: PortRef } | null {
  const fp = portFromHandle(c.sourceHandle);
  const tp = portFromHandle(c.targetHandle);
  if (!fp || !tp) return null;
  return { from: { node: c.source, port: fp }, to: { node: c.target, port: tp } };
}

const snap = (v: number) => Math.round(v / GRID) * GRID;

export function Canvas({ theme }: { theme: 'dark' | 'light' }) {
  const graph = usePatch((s) => s.graph);
  const selection = usePatch((s) => s.selection);
  const showNotice = useNotice((s) => s.show);
  const { screenToFlowPosition, zoomIn, zoomOut, getNodes, getNodesBounds, setViewport } = useReactFlow();
  const wrapRef = useRef<HTMLDivElement>(null);
  /**
   * Zoom so every block fits, but never so far out that the text on blocks gets too small to read
   * (MIN_FIT_ZOOM): on a small screen the canvas then scrolls instead.
   */
  const fitView = useCallback(() => {
    const el = wrapRef.current;
    const ns = getNodes();
    if (!el || ns.length === 0) return;
    const { width, height } = el.getBoundingClientRect();
    void setViewport(readableFit(getNodesBounds(ns), width, height));
  }, [getNodes, getNodesBounds, setViewport]);
  const [showMap, setShowMap] = useState(true);
  // Learn mode keeps the canvas quiet: no overview map (and no button for it).
  const learn = useUi((s) => s.learnMode === 'beginner');
  const loadSeq = usePatch((s) => s.loadSeq);
  // Zoom to fit whenever a whole patch is opened (file, lesson, reset).
  useEffect(() => {
    if (loadSeq === 0) return;
    const t = setTimeout(fitView, 50);
    return () => clearTimeout(t);
  }, [loadSeq, fitView]);

  // Nodes live in local state so drags are smooth; the store is updated once per drag (one undo step).
  const [nodes, setNodes] = useState<BlockFlowNode[]>([]);
  useEffect(() => {
    setNodes((prev) => toFlowNodes(graph, blocks, selection, new Map(prev.map((n) => [n.id, n]))));
  }, [graph, selection]);
  const edges = useMemo(() => toFlowEdges(graph, blocks, selection), [graph, selection]);

  const onNodesChange = useCallback((changes: NodeChange<BlockFlowNode>[]) => {
    const sel = changes.filter((c) => c.type === 'select');
    if (sel.length) {
      const s = new Set(patchStore.getState().selection.nodes);
      for (const c of sel)
        if (c.selected) s.add(c.id);
        else s.delete(c.id);
      patchStore.getState().setSelection([...s], patchStore.getState().selection.edges);
    }
    const local = changes.filter((c) => c.type === 'position' || c.type === 'dimensions');
    if (local.length) setNodes((ns) => applyNodeChanges(local, ns));
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const sel = changes.filter((c) => c.type === 'select');
    if (!sel.length) return;
    const s = new Set(patchStore.getState().selection.edges);
    for (const c of sel)
      if (c.selected) s.add(c.id);
      else s.delete(c.id);
    patchStore.getState().setSelection(patchStore.getState().selection.nodes, [...s]);
  }, []);

  const onNodeDragStop: OnNodeDrag<BlockFlowNode> = useCallback((_e, _n, dragged) => {
    const pos: Record<string, { x: number; y: number }> = {};
    for (const n of dragged) pos[n.id] = n.position;
    patchStore.getState().moveNodes(pos);
  }, []);

  const onDelete = useCallback(({ nodes: ns, edges: es }: { nodes: BlockFlowNode[]; edges: Edge[] }) => {
    patchStore.getState().removeElements(
      ns.map((n) => n.id),
      es.map((e) => e.id),
    );
  }, []);

  const isValidConnection: IsValidConnection = useCallback((c) => {
    const r = refs(c);
    return !!r && validateEdge(patchStore.getState().graph, r.from, r.to) === null;
  }, []);

  const onConnect = useCallback(
    (c: Connection) => {
      const r = refs(c);
      if (!r) return;
      const reason = patchStore.getState().connect(r.from, r.to);
      if (reason) showNotice(reason);
    },
    [showNotice],
  );

  // When a drop is refused, explain why in plain words.
  const onConnectEnd: OnConnectEnd = useCallback(
    (_e, st: FinalConnectionState) => {
      if (!st.toHandle || st.isValid !== false || !st.fromHandle) return;
      const [src, dst] =
        st.fromHandle.type === 'source' ? [st.fromHandle, st.toHandle] : [st.toHandle, st.fromHandle];
      const fp = portFromHandle(src.id);
      const tp = portFromHandle(dst.id);
      if (src.type !== 'source' || dst.type !== 'target') {
        showNotice({
          severity: 'error',
          message: 'Wires go from an output (right side of a block) to an input (left side of a block).',
        });
        return;
      }
      if (!fp || !tp) return;
      const reason = validateEdge(
        patchStore.getState().graph,
        { node: src.nodeId, port: fp },
        { node: dst.nodeId, port: tp },
      );
      if (reason) showNotice(reason);
    },
    [showNotice],
  );

  const onDragOver = useCallback((e: DragEvent) => {
    if (!e.dataTransfer.types.includes(BLOCK_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDrop = useCallback(
    (e: DragEvent) => {
      const type = e.dataTransfer.getData(BLOCK_MIME);
      if (!type || !blocks.has(type)) return;
      e.preventDefault();
      const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      patchStore.getState().addNode(type, { x: snap(p.x - 80), y: snap(p.y - 20) });
    },
    [screenToFlowPosition],
  );

  return (
    <>
      {/*
      Zoom buttons sit in their own strip above the canvas, not floating over it: floating controls covered
      the settings of any block placed in the corner under them (screenshot-m1).
    */}
      <div className="canvas-toolbar" role="toolbar" aria-label="Canvas view" data-testid="canvas-toolbar">
        <button
          type="button"
          className="btn btn-small"
          onClick={() => void zoomIn()}
          title="Zoom in"
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => void zoomOut()}
          title="Zoom out"
          aria-label="Zoom out"
        >
          −
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={fitView}
          title="Zoom so every block fits on screen (on a small screen, as far as the text stays readable)"
        >
          Fit all
        </button>
        {/* Next to the zoom buttons, not at the far right: the Live guitar strip hangs over that end. */}
        {!learn && (
          <button
            type="button"
            className={`btn btn-small toggle-btn overview-map-btn${showMap ? ' is-on' : ''}`}
            aria-pressed={showMap}
            onClick={() => setShowMap((v) => !v)}
            title="Show or hide the small overview map in the corner"
            data-testid="overview-map"
          >
            Overview map
          </button>
        )}
      </div>
      <div className="canvas-wrap" ref={wrapRef} data-tour="canvas" onDragOver={onDragOver} onDrop={onDrop}>
        <ReactFlow<BlockFlowNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onDelete={onDelete}
          // Delete/Backspace while Home or another modal covers the canvas must not remove hidden blocks.
          onBeforeDelete={async () => !modalOpen()}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          isValidConnection={isValidConnection}
          snapToGrid
          snapGrid={[GRID, GRID]}
          deleteKeyCode={['Delete', 'Backspace']}
          multiSelectionKeyCode={['Meta', 'Control']}
          minZoom={0.2}
          maxZoom={2.5}
          colorMode={theme}
          defaultEdgeOptions={{ type: 'default' }}
        >
          <Background variant={BackgroundVariant.Dots} gap={GRID} size={1} />
          {showMap && !learn && (
            <MiniMap
              pannable
              zoomable
              style={{ width: MINIMAP.width, height: MINIMAP.height }}
              nodeClassName={(n) => `mm-node cat-${(n as BlockFlowNode).data.def?.category}`}
            />
          )}
          <GhostBlock />
        </ReactFlow>
        {graph.nodes.length === 0 && (
          <div className="canvas-empty" aria-hidden="true">
            <p className="canvas-empty-title">Your pedal is empty</p>
            <p>
              Drag <strong>Input</strong> and <strong>Output</strong> from the list on the left, then pull a
              wire from the dot on the right of Input to the dot on the left of Output.
            </p>
          </div>
        )}
      </div>
    </>
  );
}
