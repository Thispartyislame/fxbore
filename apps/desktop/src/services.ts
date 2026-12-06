/**
 * The ONLY place the UI touches other agents' packages.
 * Real: block library (@fxstudio/blocks), validation, lowering and project files (@fxstudio/graph),
 *       chip limits (@fxstudio/fxcore-core).
 * Fake (src/fakes/): compile(ir) and the audio engine, until A1's backend/emulator are ready. To go live:
 *   import { compile, toolchain } from '@fxstudio/fxcore-core';
 *   import { createAudioEngine } from '@fxstudio/audio';
 */
import type {
  AsmProgram,
  AudioEngine,
  BlockDef,
  BlockType,
  ChipLimits,
  Diagnostic,
  PatchGraph,
  PortRef,
  ProgramImage,
  ProjectFile,
} from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import {
  CURRENT_SCHEMA_VERSION,
  hiddenOwner,
  loadProjectWithInfo,
  lower,
  saveProject as graphSaveProject,
  validateEdge as graphValidateEdge,
  validateGraph as graphValidateGraph,
  type LoadResult,
} from '@fxstudio/graph';
import { FXCORE_LIMITS } from '@fxstudio/fxcore-core';
import { fakeCompile, type CompileResult } from './fakes/compile.ts';
import { createFakeAudioEngine, fakeAssemble } from './fakes/audioEngine.ts';

export type { CompileResult, LoadResult };
export { ProjectLoadError } from '@fxstudio/graph';

/** What is still a stand-in. The UI shows a badge and labels placeholder output. */
export const FAKES = { compiler: true, audio: true } as const;

export const chipLimits: ChipLimits = FXCORE_LIMITS;

export const blocks: ReadonlyMap<BlockType, BlockDef> = BLOCKS;

export function validateEdge(g: PatchGraph, from: PortRef, to: PortRef): Diagnostic | null {
  return graphValidateEdge(g, from, to, blocks);
}

export function validateGraph(g: PatchGraph): Diagnostic[] {
  return graphValidateGraph(g, blocks);
}

/** graph -> lower() (real) -> compile() (fake). Lowering diagnostics come first. */
export function compilePatch(g: PatchGraph): CompileResult {
  const { ir, diagnostics } = lower(g, blocks);
  const r = fakeCompile(ir, chipLimits, (id) => hiddenOwner(id)?.node ?? id);
  return { ...r, diagnostics: [...diagnostics, ...r.diagnostics] };
}

export function assemble(asm: AsmProgram): ProgramImage {
  return fakeAssemble(asm);
}

export const APP_VERSION = '0.0.0';

export function projectFromGraph(patch: PatchGraph, viewport = { x: 0, y: 0, zoom: 1 }): ProjectFile {
  return {
    format: 'fxstudio',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    patch,
    snapshots: [],
    ui: { viewport },
  };
}

export function saveProject(p: ProjectFile): string {
  return graphSaveProject(p);
}

/** Throws ProjectLoadError with a beginner-first diagnostic if the file can't be used. */
export function loadProject(json: string): LoadResult {
  return loadProjectWithInfo(json);
}

let engine: AudioEngine | null = null;
export function getAudioEngine(): AudioEngine {
  engine ??= createFakeAudioEngine();
  return engine;
}
