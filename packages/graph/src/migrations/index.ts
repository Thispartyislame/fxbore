/**
 * Project-file migration chain (ADR-003). Each step is a pure function taking the raw JSON object of
 * schema version N and returning version N+1. Steps never mutate their input.
 *
 * Adding a version: bump CURRENT_SCHEMA_VERSION, add `vN_to_vN+1.ts` here, register it in MIGRATIONS, and add
 * a fixture under `test/fixtures/` with a test that loads it.
 */
import { v0ToV1 } from './v0_to_v1.ts';

export const CURRENT_SCHEMA_VERSION = 1;

export type RawProject = Record<string, unknown>;
export type Migration = (raw: RawProject) => RawProject;

/** MIGRATIONS[n] upgrades a version-n file to version n+1. */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  0: v0ToV1,
};

/** Runs every step from `from` up to CURRENT_SCHEMA_VERSION. Throws if a step is missing. */
export function migrate(raw: RawProject, from: number): RawProject {
  let cur = raw;
  for (let v = from; v < CURRENT_SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`No migration from schemaVersion ${v} to ${v + 1}`);
    cur = { ...step(cur), schemaVersion: v + 1 };
  }
  return cur;
}
