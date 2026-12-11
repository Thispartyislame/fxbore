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
  Snapshot,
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
  /** Saved settings (`ProjectFile.snapshots`). Saving or deleting one is not an undo step; recalling one is. */
  snapshots: Snapshot[];

  /** `id` defaults to a readable generated id; lessons pass one so goals can name the node. */
  addNode(type: BlockType, position: { x: number; y: number }, id?: NodeId): NodeId;
  removeElements(nodeIds: NodeId[], edgeIds?: EdgeId[]): void;
  moveNodes(positions: Record<NodeId, { x: number; y: number }>): void;
  /** Returns the refusal reason, or null when the wire was added. */
  connect(from: PortRef, to: PortRef): Diagnostic | null;
  setParam(nodeId: NodeId, paramId: string, value: number | string | boolean): void;
  /** Any non-wire binding: a constant, or a knob/switch/LFO/tap sugar binding (brief §4.2). */
  setBinding(nodeId: NodeId, paramId: string, binding: ParamBinding): void;
  /** Save the current settings as a snapshot; returns its id. */
  saveSnapshot(name?: string): string;
  /** Put a snapshot's settings back (one undo step). Wires are topology, so wired params are left alone. */
  recallSnapshot(id: string): void;
  renameSnapshot(id: string, name: string): void;
  deleteSnapshot(id: string): void;
  setLabel(nodeId: NodeId, label: string): void;
  /** The pedal's name (`globals.programName`): used by Save, the top bar and the pedal tab. One undo step. */
  setProgramName(name: string): void;
  setSelection(nodes: NodeId[], edges?: EdgeId[]): void;
  undo(): void;
  redo(): void;
  /** Replace the whole graph (load/new) and clear history. */
  load(graph: PatchGraph, snapshots?: Snapshot[]): void;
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

/** The settings a snapshot keeps: every binding except wires (wires are part of the patch's wiring). */
export function snapshotParams(g: PatchGraph): Snapshot['params'] {
  const out: Snapshot['params'] = {};
  for (const n of g.nodes) {
    const ps: Record<string, ParamBinding> = {};
    for (const [k, b] of Object.entries(n.params)) if (b.kind !== 'wire') ps[k] = structuredClone(b);
    out[n.id] = ps;
  }
  return out;
}

/**
 * `g` with a snapshot's settings applied (pure). Blocks or settings that no longer exist are skipped, and a
 * param that is wired now stays wired.
 */
export function applySnapshotParams(d: Draft<PatchGraph> | PatchGraph, params: Snapshot['params']): void {
  for (const n of d.nodes) {
    const ps = params[n.id];
    if (!ps) continue;
    for (const [k, b] of Object.entries(ps)) {
      if (!(k in n.params) || n.params[k]?.kind === 'wire' || b.kind === 'wire') continue;
      if (JSON.stringify(n.params[k]) !== JSON.stringify(b)) n.params[k] = structuredClone(b);
    }
  }
}

/** "Snapshot 1", "Snapshot 2", ...: the first unused number. */
export function nextSnapshotName(snaps: readonly Snapshot[]): string {
  let i = 1;
  while (snaps.some((s) => s.name === `Snapshot ${i}`)) i++;
  return `Snapshot ${i}`;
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
      snapshots: [],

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
        let g = get().graph;
        // A wire dropped on a setting that follows a knob/switch/LFO/tap replaces that binding: the wire wins,
        // and unwiring later gives back the setting's default (its constant before the binding is unknown).
        const target = g.nodes.find((n) => n.id === to.node);
        const pdef = target && deps.defs.get(target.type)?.params.find((p) => p.id === to.port);
        const sugar = target?.params[to.port];
        const unbind =
          pdef && sugar && sugar.kind !== 'const' && sugar.kind !== 'wire'
            ? ({ kind: 'const', value: pdef.default } as const)
            : null;
        if (unbind) {
          g = {
            ...g,
            nodes: g.nodes.map((n) =>
              n.id === to.node ? { ...n, params: { ...n.params, [to.port]: unbind } } : n,
            ),
          };
        }
        const reason = deps.validate(g, from, to);
        if (reason) return reason;
        // Into a param port (ADR-011) this stores a `wire` binding instead of an edge.
        commit('Connect', (d) => {
          if (unbind) {
            const n = d.nodes.find((x) => x.id === to.node);
            if (n) n.params[to.port] = { ...unbind };
          }
          mutate.connect(d, from, to, deps.defs);
        });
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

      setBinding(nodeId, paramId, binding) {
        if (binding.kind === 'wire') throw new Error('setBinding: wires are made with connect()');
        commit(
          'Change what controls a setting',
          (d) => {
            const n = d.nodes.find((x) => x.id === nodeId);
            if (!n || n.params[paramId]?.kind === 'wire') return;
            if (JSON.stringify(n.params[paramId]) === JSON.stringify(binding)) return;
            n.params[paramId] = structuredClone(binding);
          },
          `binding:${nodeId}:${paramId}:${binding.kind}`,
        );
      },

      saveSnapshot(name) {
        const snaps = get().snapshots;
        let k = snaps.length + 1;
        while (snaps.some((s) => s.id === `snap-${k}`)) k++;
        const id = `snap-${k}`;
        const snap: Snapshot = {
          id,
          name: name?.trim() || nextSnapshotName(snaps),
          params: snapshotParams(get().graph),
        };
        set({ snapshots: [...snaps, snap] });
        return id;
      },

      recallSnapshot(id) {
        const snap = get().snapshots.find((s) => s.id === id);
        if (snap) commit(`Recall ${snap.name}`, (d) => applySnapshotParams(d, snap.params));
      },

      renameSnapshot(id, name) {
        const n = name.trim();
        if (!n) return;
        set({ snapshots: get().snapshots.map((s) => (s.id === id ? { ...s, name: n } : s)) });
      },

      deleteSnapshot(id) {
        set({ snapshots: get().snapshots.filter((s) => s.id !== id) });
      },

      setLabel(nodeId, label) {
        commit('Rename', (d) => {
          const n = d.nodes.find((x) => x.id === nodeId);
          if (n) n.label = label;
        });
      },

      setProgramName(name) {
        const v = name.trim();
        if (!v) return;
        commit('Rename pedal', (d) => {
          d.globals.programName = v;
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

      load(graph, snapshots = []) {
        set({
          graph,
          snapshots,
          past: [],
          future: [],
          selection: { nodes: [], edges: [] },
          loadSeq: get().loadSeq + 1,
        });
      },
    };
  });
}
