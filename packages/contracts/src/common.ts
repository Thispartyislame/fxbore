/** Program slot in FXCore internal FLASH. 16 slots per the brief; UNVERIFIED against datasheet. */
export type Slot = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;
export const SLOTS: readonly Slot[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

export type NodeId = string;
export type EdgeId = string;
export type BlockType = string; // e.g. "filter.svf"
export type LessonId = string; // e.g. "u1-l3-clipping"

export type Severity = 'error' | 'warning' | 'info';

/**
 * Every user-visible problem. `message` is written for a beginner (brief §4.6);
 * `detail` is the expert explanation, shown one click deeper.
 */
export interface Diagnostic {
  severity: Severity;
  /** Stable machine code, e.g. "RES_MREG_OVERFLOW", "WIRE_TYPE_MISMATCH", "ASM_UNKNOWN_MNEMONIC". */
  code: string;
  message: string;
  detail?: string;
  /** Lesson or concept page that explains this problem. */
  lessonRef?: LessonId;
  nodeId?: NodeId;
  paramId?: string;
  /** 1-based line in generated or hand-written assembly. */
  line?: number;
}

/** Where a generated assembly line came from, so the code pane can highlight it. */
export interface SourceOrigin {
  nodeId: NodeId;
  blockType: BlockType;
}
