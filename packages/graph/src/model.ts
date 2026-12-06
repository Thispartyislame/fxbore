import { produce, type Draft } from 'immer';
import type {
  EdgeId,
  GraphEdge,
  GraphNode,
  NodeId,
  ParamBinding,
  PatchGraph,
  PortRef,
} from '@fxstudio/contracts';

/**
 * Graph editing operations.
 *
 * Two layers:
 * - `mutate.*` are Immer recipes: they mutate a draft in place. A3 can call them inside
 *   `produceWithPatches(graph, (d) => mutate.addNode(d, node))` to get fine-grained patches for undo/redo.
 * - The top-level functions (`addNode`, `connect`, ...) are pure: they never touch their input and return a
 *   new graph that shares unchanged parts with the old one (they are the recipes wrapped in `produce`).
 *
 * The operations do not validate wiring rules; call `validateEdge` before `connect`.
 */

type G = PatchGraph | Draft<PatchGraph>;

/** Graph data is plain JSON, so a JSON round-trip is a faithful deep copy (and needs no DOM/Node API). */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export class GraphError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

function findNodeIndex(g: G, id: NodeId): number {
  return g.nodes.findIndex((n) => n.id === id);
}

function samePort(a: PortRef, b: PortRef): boolean {
  return a.node === b.node && a.port === b.port;
}

/** Default edge id: stable and readable, derived from its endpoints. */
export function edgeIdFor(from: PortRef, to: PortRef): EdgeId {
  return `${from.node}.${from.port}->${to.node}.${to.port}`;
}

/** An empty patch with sensible globals. */
export function createGraph(id: string, programName = 'Untitled'): PatchGraph {
  return {
    id,
    nodes: [],
    edges: [],
    globals: { sampleRate: 48000, programName, lfoPins: {} },
    annotations: [],
  };
}

export const mutate = {
  addNode(g: Draft<PatchGraph>, node: GraphNode): void {
    if (findNodeIndex(g, node.id) !== -1) {
      throw new GraphError('NODE_DUPLICATE_ID', `A node with id "${node.id}" already exists.`);
    }
    g.nodes.push(clone(node) as Draft<GraphNode>);
  },

  /** Removes the node, every edge touching it, and every `wire` binding that reads from it. */
  removeNode(g: Draft<PatchGraph>, id: NodeId): void {
    const i = findNodeIndex(g, id);
    if (i === -1) return;
    g.nodes.splice(i, 1);
    for (let e = g.edges.length - 1; e >= 0; e--) {
      const edge = g.edges[e]!;
      if (edge.from.node === id || edge.to.node === id) g.edges.splice(e, 1);
    }
    for (const n of g.nodes) {
      for (const key of Object.keys(n.params)) {
        const b = n.params[key]!;
        if (b.kind === 'wire' && b.from.node === id) delete n.params[key];
      }
    }
  },

  connect(g: Draft<PatchGraph>, from: PortRef, to: PortRef, id: EdgeId = edgeIdFor(from, to)): void {
    if (g.edges.some((e) => e.id === id)) {
      throw new GraphError('EDGE_DUPLICATE_ID', `An edge with id "${id}" already exists.`);
    }
    g.edges.push({ id, from: { ...from }, to: { ...to } });
  },

  /** Removes an edge by id, or every edge between two exact ports. */
  disconnect(g: Draft<PatchGraph>, idOrFrom: EdgeId | PortRef, to?: PortRef): void {
    for (let e = g.edges.length - 1; e >= 0; e--) {
      const edge = g.edges[e]!;
      const hit =
        typeof idOrFrom === 'string'
          ? edge.id === idOrFrom
          : to !== undefined && samePort(edge.from, idOrFrom) && samePort(edge.to, to);
      if (hit) g.edges.splice(e, 1);
    }
  },

  /** Sets a param binding; `undefined` removes it (the block default applies). */
  setParam(g: Draft<PatchGraph>, nodeId: NodeId, paramId: string, binding: ParamBinding | undefined): void {
    const i = findNodeIndex(g, nodeId);
    if (i === -1) throw new GraphError('NODE_NOT_FOUND', `No node with id "${nodeId}".`);
    const node = g.nodes[i]!;
    if (binding === undefined) delete node.params[paramId];
    else node.params[paramId] = clone(binding) as Draft<ParamBinding>;
  },

  moveNode(g: Draft<PatchGraph>, nodeId: NodeId, position: { x: number; y: number }): void {
    const i = findNodeIndex(g, nodeId);
    if (i === -1) throw new GraphError('NODE_NOT_FOUND', `No node with id "${nodeId}".`);
    g.nodes[i]!.position = { x: position.x, y: position.y };
  },
};

export function addNode(g: PatchGraph, node: GraphNode): PatchGraph {
  return produce(g, (d) => mutate.addNode(d, node));
}

export function removeNode(g: PatchGraph, id: NodeId): PatchGraph {
  return produce(g, (d) => mutate.removeNode(d, id));
}

export function connect(g: PatchGraph, from: PortRef, to: PortRef, id?: EdgeId): PatchGraph {
  return produce(g, (d) => mutate.connect(d, from, to, id));
}

export function disconnect(g: PatchGraph, idOrFrom: EdgeId | PortRef, to?: PortRef): PatchGraph {
  return produce(g, (d) => mutate.disconnect(d, idOrFrom, to));
}

export function setParam(
  g: PatchGraph,
  nodeId: NodeId,
  paramId: string,
  binding: ParamBinding | undefined,
): PatchGraph {
  return produce(g, (d) => mutate.setParam(d, nodeId, paramId, binding));
}

export function moveNode(g: PatchGraph, nodeId: NodeId, position: { x: number; y: number }): PatchGraph {
  return produce(g, (d) => mutate.moveNode(d, nodeId, position));
}

/** Read helpers. */
export function getNode(g: PatchGraph, id: NodeId): GraphNode | undefined {
  return g.nodes.find((n) => n.id === id);
}

export function edgesInto(g: PatchGraph, to: PortRef): GraphEdge[] {
  return g.edges.filter((e) => samePort(e.to, to));
}
