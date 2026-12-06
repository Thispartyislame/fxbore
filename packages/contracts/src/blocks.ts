import type { BlockType, LessonId } from './common.ts';
import type { ParamBinding, PortType } from './graph.ts';
import type { ResourceKind } from './chip.ts';
import type { IRPreset, Operand, ResourceRequest } from './ir.ts';

export type Unit = 'Hz' | 'ms' | 's' | 'dB' | '%' | 'semitones' | 'ratio' | 'bpm' | 'none';

export interface ParamDocs {
  what: string;
  low: string;
  mid: string;
  high: string;
  sensibleRange: string;
}

export interface ParamDef {
  id: string;
  label: string;
  kind: 'number' | 'enum' | 'bool';
  unit: Unit;
  min?: number;
  max?: number;
  default: number | string | boolean;
  step?: number;
  taper?: 'linear' | 'log' | 'antilog';
  options?: Array<{ value: string; label: string }>;
  /** false = structural param (e.g. delay max length) that must be constant. */
  bindable: boolean;
  docs: ParamDocs;
}

export interface PortDef {
  id: string;
  label: string;
  type: PortType;
  /** true if leaving this input unwired is fine (it then reads 0 or falls back to a param). ADR-011. */
  optional?: boolean;
}

/** Every block ships with complete docs or CI fails (brief §4.6, gate 7). */
export interface BlockDocs {
  oneLiner: string;
  /** Demo: which stock source and param overrides to play for before/after. */
  hearIt: { source: string; params?: Record<string, number | string | boolean> };
  realWorld: string;
  tryThis: string[]; // 2-3 items
  underTheHood: { concept: string; diagram?: string };
  commonMistakes: string[];
  related: { blocks: BlockType[]; lessons: LessonId[] };
}

/**
 * What a block's codegen sees. Implemented by graph lowering (A2); semantics reviewed by A1.
 * Pure: the same inputs must produce the same lines (determinism).
 */
export interface CodegenContext {
  input(port: string): Operand;
  output(port: string): Operand;
  /** Constant params are folded to `imm`; bound params become registers. */
  param(id: string): Operand;
  paramValue(id: string): number | string | boolean | undefined;
  /** Request a resource; local name is namespaced to the node. */
  alloc(local: string, req: Omit<ResourceRequest, 'sym'>): Operand;
  emit(op: string, ...args: Operand[]): void;
  comment(text: string): void;
  raw(text: string): void;
  /**
   * Request a program-header preset (.SREG/.CREG/.MREG) for a symbol or settable SFR, instead of spending
   * instructions on a constant. `value` is in engineering units of `format` (ADR-013).
   */
  preset(target: Operand, value: number, format: IRPreset['format']): void;
  sampleRate: number;
}

export interface BlockDef {
  type: BlockType;
  version: number;
  category: 'io' | 'filter' | 'dynamics' | 'time' | 'modulation' | 'pitch' | 'control' | 'output' | 'expert';
  title: string;
  inputs: PortDef[];
  outputs: PortDef[];
  params: ParamDef[];
  /** Static worst-case estimate for the palette and meters before allocation. */
  cost: Partial<Record<ResourceKind, number>>;
  codegen(ctx: CodegenContext): void;
  docs: BlockDocs;
  ui?: { icon?: string; accent?: string };
  /** true for blocks holding state across samples (delays, filters' memory): a feedback loop through one is legal. */
  breaksCycles?: boolean;
  /** Upgrade a node's params saved with an older `version` (ADR-003, ADR-009). */
  migrate?(params: Record<string, ParamBinding>, fromVersion: number): Record<string, ParamBinding>;
}
