import type { BlockType, EdgeId, NodeId } from './common.ts';

export type PortType = 'audio' | 'control' | 'logic';

export interface PortRef {
  node: NodeId;
  port: string;
}

export type Curve = 'linear' | 'log' | 'antilog' | { points: Array<[number, number]> };

/** Shaping applied to any non-constant binding (brief §4.2). */
export interface BindingShape {
  /** Range in the param's engineering units. */
  min: number;
  max: number;
  curve: Curve;
  smoothingMs: number;
  invert: boolean;
}

/**
 * Universal parameter binding (M3). pot/switch/tap/lfo are sugar: lowering expands them
 * into hidden control nodes, so codegen only ever sees `const` or `wire`.
 */
export type ParamBinding =
  | { kind: 'const'; value: number | string | boolean }
  | ({ kind: 'pot'; index: 0 | 1 | 2 | 3 | 4 | 5 } & BindingShape)
  | { kind: 'switch'; index: 0 | 1 | 2 | 3 | 4; off: number; on: number }
  | ({ kind: 'tap' } & BindingShape)
  | ({ kind: 'lfo'; shape: 'sine' | 'triangle' | 'square' | 'ramp'; rateHz: number } & BindingShape)
  /** `restore`: the constant to put back when the wire is removed (ADR-011, ADR-013). */
  | ({ kind: 'wire'; from: PortRef; restore?: number | string | boolean } & BindingShape);

export interface GraphNode {
  id: NodeId;
  type: BlockType;
  /** BlockDef.version this node was created with; drives per-block migrations. */
  typeVersion: number;
  position: { x: number; y: number };
  params: Record<string, ParamBinding>;
  label?: string;
  /** Raw ASM / subpatch payload, block-specific. */
  data?: unknown;
}

export interface GraphEdge {
  id: EdgeId;
  from: PortRef;
  to: PortRef;
}

export interface PatchGlobals {
  sampleRate: number;
  programName: string;
  slot?: number;
  /** Manual LFO pins: symbol -> physical LFO name. Empty = automatic. */
  lfoPins: Record<string, string>;
}

export interface Annotation {
  id: string;
  kind: 'comment' | 'frame';
  text: string;
  rect: { x: number; y: number; w: number; h: number };
}

export interface PatchGraph {
  id: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  globals: PatchGlobals;
  annotations: Annotation[];
}

export interface Snapshot {
  id: string;
  name: string;
  /** Param bindings only; topology is shared. */
  params: Record<NodeId, Record<string, ParamBinding>>;
}

/** `.fxstudio` file (ADR-003). */
export interface ProjectFile {
  format: 'fxstudio';
  schemaVersion: number;
  appVersion: string;
  patch: PatchGraph;
  snapshots: Snapshot[];
  ui: { viewport: { x: number; y: number; zoom: number } };
  /** If set, the project was "detached to source" and the graph is read-only history. */
  detachedSource?: string;
}
