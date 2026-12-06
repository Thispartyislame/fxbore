/**
 * Names the front end recognises without a user definition:
 * - core registers R0-R15, ACC32, FLAGS and MREGs MR0-MR127 (IS v1.2 p.9, p.40; DS_V1 p.10);
 * - SFRs (IS v1.2 pp.40-41; DS_V1), including the alias OFLORLD for OFLRLD;
 * - reserved words with values (IS v1.2 pp.41-43), e.g. LFO0, SIN, NEG, L4096, USER1, SW0, NEWTT;
 * - datasheet bit-field names without an IS value (e.g. TAPDB): recognised, but they have no value.
 */
import { CORE_REGISTERS, REGISTER_BITS, SFR_ALIASES, SFR_BY_NAME } from '../chip/datasheet.ts';
import { RESERVED_WORDS } from '../isa/reserved.ts';
import { FXCORE_LIMITS } from '../chip/limits.ts';

const CORE_RE = /^r(\d+)$/i;
const MREG_RE = /^mr(\d+)$/i;

/** `r0`..`r15` (DS_V1 p.10). */
export function isCoreRegister(name: string): boolean {
  const m = CORE_RE.exec(name);
  return !!m && Number(m[1]) < FXCORE_LIMITS.coreRegisters.value;
}

/** `mr0`..`mr127` (DS_V1 p.11). */
export function isMreg(name: string): boolean {
  const m = MREG_RE.exec(name);
  return !!m && Number(m[1]) < FXCORE_LIMITS.mregs.value;
}

/** Special function register (canonical name or alias). */
export function isSfr(name: string): boolean {
  const lower = name.toLowerCase();
  return SFR_BY_NAME.has(lower) || SFR_ALIASES.has(lower);
}

/** CREG names from the datasheet (R0-R15, ACC32, FLAGS), lower case. */
const CREG_NAMES: ReadonlySet<string> = new Set(CORE_REGISTERS.map((r) => r.name.toLowerCase()));

/** Bit-field names from the datasheet, lower case. */
const BIT_NAMES: ReadonlySet<string> = new Set(
  REGISTER_BITS.flatMap((r) => r.fields.map((f) => f.name.toLowerCase())),
);

export type NameClass = 'creg' | 'mreg' | 'sfr' | 'reserved' | 'bit';

/** Classify a predefined name, or undefined if it is not predefined. */
export function classifyName(name: string): NameClass | undefined {
  const lower = name.toLowerCase();
  if (CREG_NAMES.has(lower)) return 'creg';
  if (isMreg(lower)) return 'mreg';
  if (isSfr(lower)) return 'sfr';
  if (RESERVED_WORDS.has(lower)) return 'reserved';
  if (BIT_NAMES.has(lower)) return 'bit';
  return undefined;
}

export function isPredefinedName(name: string): boolean {
  return classifyName(name) !== undefined;
}
