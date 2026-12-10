/**
 * The ONLY place the UI touches other agents' packages.
 * Block library (@fxstudio/blocks); validation, lowering and project files (@fxstudio/graph);
 * compile, assemble, chip limits and the emulator (@fxstudio/fxcore-core); the audio engine (@fxstudio/audio).
 *
 * Pipeline per graph: lower(graph) -> compile(ir) -> toolchain.assemble(asm text) -> ProgramImage, which the
 * simulator runs on the real emulator. Every number the UI shows comes out of this pipeline.
 */
import type {
  AsmProgram,
  AudioEngine,
  BlockDef,
  BlockType,
  ChipLimits,
  Diagnostic,
  NodeId,
  PatchGraph,
  PortRef,
  ProgramImage,
  ProjectFile,
  ResourceKind,
  ResourceReport,
  Snapshot,
} from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import {
  CURRENT_SCHEMA_VERSION,
  hiddenOwner,
  loadProjectWithInfo,
  lower,
  ProjectLoadError,
  saveProject as graphSaveProject,
  validateEdge as graphValidateEdge,
  validateGraph as graphValidateGraph,
  type LoadResult,
} from '@fxstudio/graph';
import type { LiveAudioEngine } from '@fxstudio/audio';
import { DAMAGED_PROJECT, projectShapeProblem } from './lib/projectCheck.ts';
import {
  availableResources,
  compile,
  createEmulator,
  EmulatorUnsupportedError,
  FXCORE_LIMITS,
  toolchain,
} from '@fxstudio/fxcore-core';

export type { LoadResult };
/**
 * Writing to a real pedal and native "Save as…" (A4's `@fxstudio/programmers`). The Sandbox backend reaches the
 * pedal's USB drive through Tauri commands; in a plain browser it sees no drives at all.
 */
export {
  AUDITION_STEPS,
  createDefaultSaveFile,
  createSandboxBackend,
  flashConfirmedSteps,
  flashSteps,
  isSlot,
  MemoryFileSystem,
  ProgrammerError,
  RAM_FILE_NAME,
  REPLUG_STEP,
  SANDBOX_NOTES,
  SANDBOX_UNVERIFIED,
  SAVE_KINDS,
  slotFileName,
  STOP_STEPS,
} from '@fxstudio/programmers';
export type {
  FileSystemPort,
  FlashOutcome,
  SandboxDeviceInfo,
  SandboxDriveState,
  SandboxGuide,
  SandboxMscBackend,
  SaveFile,
} from '@fxstudio/programmers';

/** True inside the desktop shell (Tauri), where the app can reach USB drives and native save dialogs. */
export function isDesktopApp(): boolean {
  const internals = (globalThis as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === 'function';
}
export { ProjectLoadError } from '@fxstudio/graph';
/** Pure graph builders, for patches the app makes itself (e.g. a block's "Hear it" demo). */
export { createGraph, connect as connectPorts, portsOf } from '@fxstudio/graph';

export const chipLimits: ChipLimits = FXCORE_LIMITS;

export const blocks: ReadonlyMap<BlockType, BlockDef> = BLOCKS;

/** Messages are shown as sentences: some package messages start with a block title in lower case ("the Gain block…"). */
export function asSentence(d: Diagnostic): Diagnostic {
  const m = d.message;
  return m && m[0] !== m[0]!.toUpperCase() ? { ...d, message: m[0]!.toUpperCase() + m.slice(1) } : d;
}

export function validateEdge(g: PatchGraph, from: PortRef, to: PortRef): Diagnostic | null {
  const d = graphValidateEdge(g, from, to, blocks);
  return d && asSentence(d);
}

export function validateGraph(g: PatchGraph): Diagnostic[] {
  return graphValidateGraph(g, blocks);
}

/** Can the simulator run this program? `ok: false` means the simulator plays silence, never the dry sound. */
export type SimStatus =
  { ok: true } | { ok: false; reason: 'no-program' | 'unsupported'; message: string; detail?: string };

export interface CompileResult {
  asm: AsmProgram;
  /** Usage per node is keyed by the **visible** node (hidden control nodes are folded into their owner). */
  report: ResourceReport;
  /** Lowering, compile and assembler diagnostics, in that order. */
  diagnostics: Diagnostic[];
  /** The assembled program, or null if any step reported an error. */
  image: ProgramImage | null;
  sim: SimStatus;
}

/** Visible node that owns a (possibly hidden, `owner#param`) IR node id (ADR-014). */
export function ownerOf(nodeId: NodeId): NodeId {
  return hiddenOwner(nodeId)?.node ?? nodeId;
}

/**
 * True when the pipeline could not compute this resource (ADR-014). Today that is the time budget: no
 * document gives per-instruction clock costs, so compile reports `unknown: ['insclks']` and/or NaN.
 */
export function isUnknown(report: ResourceReport, kind: ResourceKind): boolean {
  if (report.unknown?.includes(kind)) return true;
  const v = report.used[kind];
  return typeof v !== 'number' || !Number.isFinite(v);
}

const errorsIn = (ds: readonly Diagnostic[]) => ds.some((d) => d.severity === 'error');

function emptyReport(sampleRate: number): ResourceReport {
  const zero = {
    instructions: 0,
    insclks: 0,
    coreRegs: 0,
    mregs: 0,
    delayWords: 0,
    sineLfos: 0,
    rampLfos: 0,
  };
  return { used: zero, available: availableResources(sampleRate), byNode: {} };
}

function bugDiagnostic(step: string, e: unknown): Diagnostic {
  return {
    severity: 'error',
    code: 'APP_PIPELINE_CRASH',
    message: `Something went wrong while ${step}. This is a bug in the app, not your patch. Your work is safe.`,
    detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
  };
}

/**
 * The assembler checks code the app generated, so anything it reports is the app's fault, and its messages are
 * written for people who write assembly. Users get a plain sentence; the assembler's own words stay one click
 * deeper (`detail`).
 */
export function fromAssembler(d: Diagnostic): Diagnostic {
  const own = [d.message, d.detail].filter(Boolean).join(' | ');
  return {
    ...d,
    code: `ASM_${d.code}`,
    message:
      d.severity === 'error'
        ? "The chip program the app wrote for this patch has a mistake, so it can't run. This is a bug in the app, not your patch. Your work is safe."
        : "The app noticed something odd in the chip program it wrote for this patch. It still runs. This is the app's problem, not yours.",
    detail: `Assembler: ${own}`,
  };
}

/** Fold hidden control nodes into their visible owner, for highlighting and "biggest users". */
function toVisible(asm: AsmProgram, report: ResourceReport): { asm: AsmProgram; report: ResourceReport } {
  const lines = asm.lines.map((l) =>
    l.origin && ownerOf(l.origin.nodeId) !== l.origin.nodeId
      ? { ...l, origin: { ...l.origin, nodeId: ownerOf(l.origin.nodeId) } }
      : l,
  );
  const byNode: ResourceReport['byNode'] = {};
  for (const id of Object.keys(report.byNode).sort()) {
    const into = (byNode[ownerOf(id)] ??= {});
    for (const [k, n] of Object.entries(report.byNode[id] ?? {}) as Array<[ResourceKind, number]>)
      into[k] = (into[k] ?? 0) + n;
  }
  return { asm: { ...asm, lines }, report: { ...report, byNode } };
}

/** One emulator on the main thread, only to ask "will the simulator accept this program?". */
let probe: ReturnType<typeof createEmulator> | null = null;
export function simStatusFor(image: ProgramImage | null, diagnostics: readonly Diagnostic[]): SimStatus {
  if (!image) {
    const first = diagnostics.find((d) => d.severity === 'error');
    return {
      ok: false,
      reason: 'no-program',
      message: "The simulator is silent because this patch can't be turned into a chip program yet.",
      ...(first ? { detail: first.message } : {}),
    };
  }
  try {
    probe ??= createEmulator(48000);
    probe.load(image);
    return { ok: true };
  } catch (e) {
    if (e instanceof EmulatorUnsupportedError)
      return {
        ok: false,
        reason: 'unsupported',
        message:
          "The simulator can't play this patch yet: it uses a chip instruction the simulator doesn't know. It plays silence instead. The program itself is fine for the real chip.",
        detail: e.message,
      };
    throw e;
  }
}

/** graph -> lower() -> compile() -> assemble(). Never throws; failures come back as diagnostics. */
export function compilePatch(g: PatchGraph): CompileResult {
  const r = compileRaw(g);
  return { ...r, diagnostics: r.diagnostics.map(asSentence) };
}

function compileRaw(g: PatchGraph): CompileResult {
  const diagnostics: Diagnostic[] = [];
  const fail = (asm: AsmProgram, report: ResourceReport): CompileResult => ({
    asm,
    report,
    diagnostics,
    image: null,
    sim: simStatusFor(null, diagnostics),
  });
  const rate = g.globals.sampleRate;
  const empty: AsmProgram = { name: g.globals.programName, lines: [] };

  let ir;
  try {
    const lowered = lower(g, blocks);
    ir = lowered.ir;
    diagnostics.push(...lowered.diagnostics);
  } catch (e) {
    diagnostics.push(bugDiagnostic('reading your blocks', e));
    return fail(empty, emptyReport(rate));
  }
  if (errorsIn(diagnostics)) return fail(empty, emptyReport(rate));

  let compiled;
  try {
    compiled = compile(ir);
  } catch (e) {
    diagnostics.push(bugDiagnostic('turning your blocks into chip code', e));
    return fail(empty, emptyReport(rate));
  }
  diagnostics.push(...compiled.diagnostics);
  const { asm, report } = toVisible(compiled.asm, compiled.report);
  if (errorsIn(compiled.diagnostics)) return fail(asm, report);

  let image: ProgramImage | null = null;
  try {
    const a = toolchain.assemble(asmText(asm), { name: g.globals.programName });
    diagnostics.push(...a.diagnostics.map(fromAssembler));
    if (!errorsIn(a.diagnostics) && a.image) image = a.image;
  } catch (e) {
    diagnostics.push(bugDiagnostic('assembling the chip program', e));
  }
  if (!image) return fail(asm, report);
  return { asm, report, diagnostics, image, sim: simStatusFor(image, diagnostics) };
}

export function asmText(asm: AsmProgram): string {
  return asm.lines.map((l) => l.text).join('\n') + '\n';
}

/**
 * The files "Export" writes for a compile result, or null if the patch can't be built into a program.
 * `.fxc` is exactly the code pane's text (the official FXCore assembler accepts it); `.hex` is the assembled
 * program as Intel HEX, byte-identical to what the official assembler writes for that source (ADR-012).
 */
export function exportFiles(r: CompileResult): { fxc: string; hex: string } | null {
  if (!r.image) return null;
  return { fxc: asmText(r.asm), hex: toolchain.toHex(r.image) };
}

/** Read an Intel HEX file back into a program image (used to check exports). */
export function imageFromHex(hex: string): ProgramImage {
  return toolchain.fromHex(hex);
}

/** Assemble `.fxc` text with our assembler (used to check exports). */
export function assembleText(fxc: string, name: string): ProgramImage | null {
  return toolchain.assemble(fxc, { name }).image ?? null;
}

/** A program with no instructions: every output stays at zero. What the simulator plays when it can't run. */
let silent: ProgramImage | null = null;
export function silentImage(): ProgramImage {
  if (!silent) {
    const a = toolchain.assemble('; silence\n', { name: 'silence' });
    if (!a.image) throw new Error(`could not assemble the silent program: ${a.diagnostics[0]?.detail ?? ''}`);
    silent = a.image;
  }
  return silent;
}

/** What the simulator should load for a compile result: the program, or silence. */
export function simImage(r: CompileResult): ProgramImage {
  return r.sim.ok && r.image ? r.image : silentImage();
}

export const APP_VERSION = '0.0.0';

export function projectFromGraph(
  patch: PatchGraph,
  viewport = { x: 0, y: 0, zoom: 1 },
  snapshots: Snapshot[] = [],
): ProjectFile {
  return {
    format: 'fxstudio',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    patch,
    snapshots,
    ui: { viewport },
  };
}

export function saveProject(p: ProjectFile): string {
  return graphSaveProject(p);
}

/**
 * Throws ProjectLoadError with a beginner-first diagnostic if the file can't be used. Runs every block's
 * migrations (an old Pot block's 0-based pot number becomes the 1-based one the Inspector shows), and refuses a
 * damaged file before anything tries to show it (`projectShapeProblem`).
 */
export function loadProject(json: string): LoadResult {
  // The shape check runs before the block migrations, which assume every node is a block.
  const problem = projectShapeProblem(loadProjectWithInfo(json).project);
  if (problem)
    throw new ProjectLoadError({
      severity: 'error',
      code: 'PROJECT_DAMAGED',
      message: DAMAGED_PROJECT,
      detail: `${problem}.`,
    });
  const r = loadProjectWithInfo(json, blocks);
  projectShapeProblem(r.project); // fills in the optional lists again on this fresh copy
  return r;
}

/** Live guitar input (ADR-018): A4's engine extras and their plain-words error. */
export { LiveInputError } from '@fxstudio/audio';
export type { LiveAudioEngine, LiveInputInfo } from '@fxstudio/audio';

/** An audio engine plus the AudioContext it owns. */
/** What the headphones play: the pedal's stereo outputs, or one of them in both ears. */
export type ListenMode = 'stereo' | 'left' | 'right';

export interface SimEngineHandle {
  /** A4's desktop engine: the contract plus live input (device list, input meter, delay, unplug event). */
  engine: LiveAudioEngine;
  /** The rate the AudioContext (and so the emulator inside it) really runs at. */
  readonly sampleRate: number;
  /** Output trim after the emulator, in dB (0 or less), for A/B level matching. Meters read before it. */
  readonly trimDb: number;
  setTrimDb(db: number): void;
  /** Which output each ear hears (after the trim and meters). Doesn't change the program. */
  setListen(mode: ListenMode): void;
  /** Peaks of the last ~170 ms in the [left, right] ear, after the listening choice, in dBFS. For tests. */
  earPeaksDb(): [number, number];
  /** Peak of the last ~170 ms that went to the left speaker (after the trim), in dBFS. For tests and debugging. */
  speakerPeakDb(): number;
  /** Stops the engine and closes its AudioContext. */
  close(): Promise<void>;
}

/** A new engine whose AudioContext runs at `sampleRate`. Browser only (dynamic import). */
export async function createSimEngine(sampleRate: number): Promise<SimEngineHandle> {
  const mod = await import('./audio/engine.ts');
  return mod.createSimEngine(sampleRate);
}

let current: SimEngineHandle | null = null;
let listenMode: ListenMode = 'stereo';
/** Set what the headphones play; kept for engines made later (a new sample rate makes a new one). */
export function setListenMode(mode: ListenMode): void {
  listenMode = mode;
  current?.setListen(mode);
}
let queue: Promise<unknown> = Promise.resolve();
/**
 * The simulator's audio engine: A4's AudioWorklet host running A1's emulator (ADR-010). Created on first use,
 * so importing this module never touches Web Audio (Node tests import it).
 *
 * An AudioContext's sample rate is fixed when it is created, and the emulator inside it is built for that
 * rate. When the patch's sample rate changes, the old context is stopped and closed and a new one is made.
 * Calls are queued so two quick changes never leave two contexts alive.
 */
export function getAudioEngine(sampleRate = 48000): Promise<SimEngineHandle> {
  const run = async (): Promise<SimEngineHandle> => {
    if (current && current.sampleRate === sampleRate) return current;
    if (current) {
      const old = current;
      current = null;
      await old.close();
    }
    current = await createSimEngine(sampleRate);
    current.setListen(listenMode);
    return current;
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

/** The engine handle if Play has been pressed at least once, else null. */
export function currentSimHandle(): SimEngineHandle | null {
  return current;
}

/** The engine if Play has been pressed at least once, else null (nothing is created). */
export function currentAudioEngine(): AudioEngine | null {
  return current?.engine ?? null;
}
