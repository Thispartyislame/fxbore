import type { BlockType, NodeId } from './common.ts';
import type { ResourceKind } from './chip.ts';

/**
 * IR: the hand-off from graph lowering (A2) to the codegen backend/allocator (A1).
 * Fully serialisable (structured-clone safe) so it can cross Worker boundaries and be snapshot-tested.
 * All ordering is deterministic (ADR-005).
 */
export interface IR {
  irVersion: 1;
  name: string;
  sampleRate: number;
  /** Topologically ordered; ties broken by NodeId string compare. */
  instances: IRInstance[];
  /** Header presets requested by lowering for constant params. */
  presets: IRPreset[];
}

/**
 * Symbol names are global: `${nodeId}::${local}`. The allocator maps them to physical resources.
 *
 * Sub-symbols of a resource `S` (ADR-013; each form was assembled by the official FXCoreCmdAsm 2026.1):
 * - `sineLfo`: `S` as an operand of CHR = `LFOn|SIN`; `S.COS` = `LFOn|COS`; `S.S` / `S.C` / `S.F` = SFRs
 *   `LFOn_S` / `LFOn_C` / `LFOn_F` (IS v1.2 p.37, p.41).
 * - `rampLfo`: `S.R` / `S.F` = SFRs `RAMPn_R` / `RAMPn_F` (IS v1.2 p.41).
 * - `delay`: `S` = the address of the head of the block (IS v1.2 p.28, p.37).
 * The allocator never assigns R15 as a wire register in a program that uses CHR (IS v1.2 p.37).
 */
export type SymbolName = string;

export type ResourceClass = 'coreReg' | 'mreg' | 'delay' | 'sineLfo' | 'rampLfo';

export interface ResourceRequest {
  sym: SymbolName;
  cls: ResourceClass;
  /** Words, for `delay`. */
  size?: number;
  /**
   * `sample`: value is dead at the end of the instance's code -> shareable.
   * `wire`: a block's output, live from the producing instance until its last consumer has run (ADR-009).
   * `persistent`: state that must survive between samples (filter state, delay lines).
   */
  lifetime: 'sample' | 'wire' | 'persistent';
  /** Pin to a specific physical resource (user override from Global settings). */
  pin?: string;
}

export type Operand =
  | { sym: SymbolName } // allocated by A1
  | { phys: string } // fixed hardware name, e.g. "in0", "pot0_smth", "out1"
  | { imm: number; format?: string } // engineering value; A1 converts to the operand's fixed format
  | { label: string };

export type IRLine =
  { op: string; args: Operand[]; comment?: string } | { comment: string } | { raw: string }; // Raw ASM block passthrough, symbols written as {{local}}

export interface IRInstance {
  nodeId: NodeId;
  blockType: BlockType;
  /** The block's user-facing title, for comments in generated code (ADR-014). */
  title?: string;
  resources: ResourceRequest[];
  code: IRLine[];
}

/**
 * `IRPreset.sym` for the program header's MAXTEMPO (SFR 44, settable by `.SREG`, 32 bits: IS v1.2 p.41, p.46;
 * header SFR word 7). Format `'int'`, a whole number of samples from 1 to 2^31-1 (ADR-024).
 */
export const MAXTEMPO_PRESET_SYM = 'MAXTEMPO';

export interface IRPreset {
  /** A declared symbol, or a fixed settable register by name with no `::` (only `MAXTEMPO_PRESET_SYM`, ADR-024). */
  sym: SymbolName;
  value: number;
  /** `'S.31'`: a fraction in -1..1 (written with a decimal point); `'int'`: raw register bits. Others are errors (ADR-014). */
  format: 'S.31' | 'int';
}

export interface ResourceReport {
  used: Record<ResourceKind, number>;
  available: Record<ResourceKind, number>;
  /**
   * Keyed by IR node id. Hidden control nodes created by lowering appear as `owner#param`; consumers map them
   * back with `hiddenOwner()` from `@fxstudio/graph` (ADR-014). The same holds for `AsmLine.origin.nodeId`.
   */
  byNode: Record<NodeId, Partial<Record<ResourceKind, number>>>;
  /**
   * Kinds whose usage cannot be computed (no documented cost), e.g. `'insclks'` until the per-instruction clock
   * table exists (ADR-008). The UI shows "unknown" for these and ignores their `used`/`byNode` numbers.
   */
  unknown?: ResourceKind[];
}
