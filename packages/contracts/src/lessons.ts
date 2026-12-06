import type { BlockType, LessonId, NodeId } from './common.ts';

/** Goal checks run against the live PatchGraph (brief §4.6). */
export type GoalCheck =
  | { kind: 'hasNode'; type: BlockType; as?: string }
  | { kind: 'hasEdge'; from: { node: string; port: string }; to: { node: string; port: string } }
  | { kind: 'param'; node: string; param: string; min?: number; max?: number; equals?: unknown }
  | { kind: 'binding'; node: string; param: string; bindingKind: string }
  | { kind: 'auditioned' }
  | { kind: 'all'; checks: GoalCheck[] }
  | { kind: 'any'; checks: GoalCheck[] }
  | { kind: 'not'; check: GoalCheck };
/* `node` in checks is either a NodeId or an alias bound by an earlier `hasNode.as`. */

export type StepAction =
  | { kind: 'highlight'; target: string } // data-tour id of a UI element
  | { kind: 'ghostBlock'; type: BlockType; position: { x: number; y: number } }
  | { kind: 'play'; source: string }
  | { kind: 'loadPatch'; patch: string };

export interface LessonStep {
  id: string;
  /** Heading id inside the lesson's markdown file whose section is this step's text. */
  textRef: string;
  actions: StepAction[];
  goal?: GoalCheck;
  /** nudge -> stronger hint -> "show me" (applies `solution`). */
  hints: [string, string];
  solution?: { addNodes?: Array<{ id: NodeId; type: BlockType }>; patch?: string };
}

export interface LessonScript {
  id: LessonId;
  unit: number;
  title: string;
  /** Path under content/lessons/ of the markdown text. */
  markdown: string;
  startPatch?: string;
  steps: LessonStep[];
}
