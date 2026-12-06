/**
 * Editor state: the contract `PatchGraph` plus selection, with undo/redo built from Immer patches.
 * Created via a factory so tests can inject fake block defs and validators.
 */
import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from 'immer';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createGraph, edgeIdFor, mutate } from '@fxstudio/graph';
import type {
  BlockDef,
  BlockType,
  Diagnostic,
  EdgeId,
  GraphNode,
  NodeId,
  ParamBinding,
  PatchGraph,
  PortRef,
} from '@fxstudio/contracts';

enablePatches();

export interface HistoryEntry {
  label: string;
  patches: Patch[];
  inverse: Patch[];
  /** Consecutive edits with the same key within COALESCE_MS merge into one undo step. */
  key?: string;
  at: number;
}

export interface Selection {
  nodes: NodeId[];
  edges: EdgeId[];
}

export interface PatchState {
  graph: PatchGraph;
  selection: Selection;
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Bumped by `load()`, so the canvas knows to zoom to fit a newly opened patch. */
  loadSeq: number;

  /** `id` defaults to a readable generated id; lessons pass one so goals can name the node. */
  addNode(type: BlockType, position: { x: number; y: number }, id?: NodeId): NodeId;
  removeElements(nodeIds: NodeId[], edgeIds?: EdgeId[]): void;
  moveNodes(positions: Record<NodeId, { x: number; y: number }>): void;
  /** Returns the refusal reason, or null when the wire was added. */
  connect(from: PortRef, to: PortRef): Diagnostic | null;
  setParam(nodeId: NodeId, paramId: string, value: number | string | boolean): void;
  setLabel(nodeId: NodeId, label: string): void;
  setSelection(nodes: NodeId[], edges?: EdgeId[]): void;
  undo(): void;
  redo(): void;
  /** Replace the whole graph (load/new) and clear history. */
  load(graph: PatchGraph): void;
}

export interface PatchStoreDeps {
  defs: ReadonlyMap<BlockType, BlockDef>;
  validate(g: PatchGraph, from: PortRef, to: PortRef): Diagnostic | null;
  now?: () => number;
}

export const COALESCE_MS = 1000;
export const HISTORY_LIMIT = 200;

export function emptyGraph(name = 'Untitled pedal'): PatchGraph {
  return createGraph('patch-1', name);
}

/** Readable, deterministic ids: "gain-1", "gain-2", ... */
export function nextNodeId(g: PatchGraph, type: BlockType): NodeId {
  const prefix = (type.split('.').pop() ?? 'node').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'node';
  let max = 0;
  for (const n of g.nodes) {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(n.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

export function edgeId(from: PortRef, to: PortRef): EdgeId {
  return edgeIdFor(from, to);
}

export function defaultParams(def: BlockDef): Record<string, ParamBinding> {
  const out: Record<string, ParamBinding> = {};
  for (const p of def.params) out[p.id] = { kind: 'const', value: p.default };
  return out;
}

export function createPatchStore(
  deps: PatchStoreDeps,
  initial: PatchGraph = emptyGraph(),
): StoreApi<PatchState> {
  const now = deps.now ?? (() => Date.now());

  return createStore<PatchState>()((set, get) => {
    /** Apply a recipe to the graph and record one undo step. */
    const commit = (label: string, recipe: (d: Draft<PatchGraph>) => void, key?: string): boolean => {
      const [next, patches, inverse] = produceWithPatches(get().graph, recipe);
      if (patches.length === 0) return false;
      const t = now();
      const past = get().past;
      const last = past[past.length - 1];
      let entry: HistoryEntry = { label, patches, inverse, at: t };
      if (key !== undefined) entry.key = key;
      let newPast: HistoryEntry[];
      if (key !== undefined && last && last.key === key && t - last.at < COALESCE_MS) {
        entry = { ...entry, patches: [...last.patches, ...patches], inverse: [...inverse, ...last.inverse] };
        newPast = [...past.slice(0, -1), entry];
      } else {
        newPast = [...past, entry].slice(-HISTORY_LIMIT);
      }
      set({ graph: next, past: newPast, future: [] });
      return true;
    };

    const pruneSelection = (g: PatchGraph, s: Selection): Selection => ({
      nodes: s.nodes.filter((id) => g.nodes.some((n) => n.id === id)),
      edges: s.edges.filter((id) => g.edges.some((e) => e.id === id)),
    });

    return {
      graph: initial,
      selection: { nodes: [], edges: [] },
      past: [],
      future: [],
      loadSeq: 0,

      addNode(type, position, wantId) {
        const def = deps.defs.get(type);
        if (!def) throw new Error(`Unknown block type ${type}`);
        const id = wantId ?? nextNodeId(get().graph, type);
        const node: GraphNode = {
          id,
          type,
          typeVersion: def.version,
          position: { x: position.x, y: position.y },
          params: defaultParams(def),
        };
        commit(`Add ${def.title}`, (d) => mutate.addNode(d, node));
        set({ selection: { nodes: [id], edges: [] } });
        return id;
      },

      removeElements(nodeIds, edgeIds = []) {
        const nodes = new Set(nodeIds);
        const edges = new Set(edgeIds);
        commit('Delete', (d) => {
          for (const id of edges) mutate.disconnect(d, id);
          // removeNode also drops edges touching the node and `wire` bindings that read from it.
          for (const id of nodes) mutate.removeNode(d, id);
        });
        set({ selection: pruneSelection(get().graph, get().selection) });
      },

      moveNodes(positions) {
        commit('Move', (d) => {
          for (const n of d.nodes) {
            const p = positions[n.id];
            if (p && (p.x !== n.position.x || p.y !== n.position.y)) n.position = { x: p.x, y: p.y };
          }
        });
      },

      connect(from, to) {
        const g = get().graph;
        const reason = deps.validate(g, from, to);
        if (reason) return reason;
        // Into a param port (ADR-011) this stores a `wire` binding instead of an edge.
        commit('Connect', (d) => mutate.connect(d, from, to, deps.defs));
        return null;
      },

      setParam(nodeId, paramId, value) {
        commit(
          'Change parameter',
          (d) => {
            const n = d.nodes.find((x) => x.id === nodeId);
            if (!n) return;
            const cur = n.params[paramId];
            if (cur?.kind === 'const' && cur.value === value) return;
            n.params[paramId] = { kind: 'const', value };
          },
          `param:${nodeId}:${paramId}`,
        );
      },

      setLabel(nodeId, label) {
        commit('Rename', (d) => {
          const n = d.nodes.find((x) => x.id === nodeId);
          if (n) n.label = label;
        });
      },

      setSelection(nodes, edges = []) {
        const s = get().selection;
        const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
        if (same(s.nodes, nodes) && same(s.edges, edges)) return;
        set({ selection: { nodes: [...nodes], edges: [...edges] } });
      },

      undo() {
        const { past, future, graph, selection } = get();
        const entry = past[past.length - 1];
        if (!entry) return;
        const g = applyPatches(graph, entry.inverse);
        set({
          graph: g,
          past: past.slice(0, -1),
          future: [...future, entry],
          selection: pruneSelection(g, selection),
        });
      },

      redo() {
        const { past, future, graph, selection } = get();
        const entry = future[future.length - 1];
        if (!entry) return;
        const g = applyPatches(graph, entry.patches);
        set({
          graph: g,
          past: [...past, { ...entry, key: undefined }],
          future: future.slice(0, -1),
          selection: pruneSelection(g, selection),
        });
      },

      load(graph) {
        set({ graph, past: [], future: [], selection: { nodes: [], edges: [] }, loadSeq: get().loadSeq + 1 });
      },
    };
  });
}
