import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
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
import { portFromHandle, toFlowEdges, toFlowNodes, type BlockFlowNode } from '../lib/flow.ts';
import { BlockNode } from './BlockNode.tsx';
import { useLesson } from '../lessons/index.ts';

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
  const { screenToFlowPosition, fitView, zoomIn, zoomOut } = useReactFlow();
  const [showMap, setShowMap] = useState(true);
  const loadSeq = usePatch((s) => s.loadSeq);
  // Zoom to fit whenever a whole patch is opened (file, lesson, reset).
  useEffect(() => {
    if (loadSeq === 0) return;
    const t = setTimeout(() => void fitView({ maxZoom: 1.2, padding: 0.3 }), 50);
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
          onClick={() => void fitView({ maxZoom: 1.2, padding: 0.3 })}
          title="Zoom so every block fits on screen"
        >
          Fit all
        </button>
        <span className="spacer" />
        <button
          type="button"
          className={`btn btn-small toggle-btn${showMap ? ' is-on' : ''}`}
          aria-pressed={showMap}
          onClick={() => setShowMap((v) => !v)}
          title="Show or hide the small overview map in the corner"
        >
          Overview map
        </button>
      </div>
      <div className="canvas-wrap" data-tour="canvas" onDragOver={onDragOver} onDrop={onDrop}>
        <ReactFlow<BlockFlowNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onDelete={onDelete}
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
          {showMap && (
            <MiniMap
              pannable
              zoomable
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
