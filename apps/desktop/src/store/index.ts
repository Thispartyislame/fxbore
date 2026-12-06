import { useStore } from 'zustand';
import type { PatchGraph } from '@fxstudio/contracts';
import { blocks, compilePatch, validateEdge, type CompileResult } from '../services.ts';
import { createPatchStore, type PatchState } from './patchStore.ts';

export const patchStore = createPatchStore({ defs: blocks, validate: validateEdge });

export function usePatch<T>(selector: (s: PatchState) => T): T {
  return useStore(patchStore, selector);
}

const compiled = new WeakMap<PatchGraph, CompileResult>();
/** Compile once per graph object (graphs are immutable, so the reference is the cache key). */
export function compileCached(g: PatchGraph): CompileResult {
  let r = compiled.get(g);
  if (!r) {
    r = compilePatch(g);
    compiled.set(g, r);
  }
  return r;
}

export function useCompiled(): CompileResult {
  return compileCached(usePatch((s) => s.graph));
}
