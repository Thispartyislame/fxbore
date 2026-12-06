/**
 * The ONLY place the UI touches other agents' packages. Everything here is currently a fake from
 * `src/fakes/`; to go live, swap each line for the real package root import, e.g.
 *   import { BLOCKS } from '@fxstudio/blocks';
 *   import { lower, validateEdge } from '@fxstudio/graph';
 *   import { compile, toolchain, FXCORE_LIMITS } from '@fxstudio/fxcore-core';
 *   import { createAudioEngine } from '@fxstudio/audio';
 * The rest of the app imports from here and from '@fxstudio/contracts' only.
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
} from '@fxstudio/contracts';
import { FAKE_BLOCKS } from './fakes/blocks.ts';
import { FAKE_LIMITS } from './fakes/chip.ts';
import { fakeValidateEdge } from './fakes/validate.ts';
import { fakeCompile, type CompileResult } from './fakes/compile.ts';
import { createFakeAudioEngine, fakeAssemble } from './fakes/audioEngine.ts';

export type { CompileResult };

/** Whether the services below are fakes (shown as a badge in the UI). */
export const USING_FAKES = true;

/** Chip facts (real: `FXCORE_LIMITS`). */
export const chipLimits: ChipLimits = FAKE_LIMITS;

export const blocks: ReadonlyMap<BlockType, BlockDef> = FAKE_BLOCKS;

export function validateEdge(g: PatchGraph, from: PortRef, to: PortRef): Diagnostic | null {
  return fakeValidateEdge(g, from, to, blocks);
}

/** graph -> lower() -> compile(). Real version: `compile(lower(g, BLOCKS).ir)` plus merged diagnostics. */
export function compilePatch(g: PatchGraph): CompileResult {
  return fakeCompile(g, blocks);
}

export function assemble(asm: AsmProgram): ProgramImage {
  return fakeAssemble(asm);
}

let engine: AudioEngine | null = null;
export function getAudioEngine(): AudioEngine {
  engine ??= createFakeAudioEngine();
  return engine;
}
