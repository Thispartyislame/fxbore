/**
 * Names the front end recognises without a user definition.
 *
 * 1. Datasheet names (verified, DS_V1): core registers R0-R15, ACC32, FLAGS; MREGs MR0-MR127;
 *    every SFR named in the datasheet; bit-field names of FLAGS/PIN/SWITCH/BOOTSTAT.
 * 2. Names observed in the official example programs that the datasheet does not define as
 *    registers (UNVERIFIED: names only, no values): mask/selector constants such as `sw0`,
 *    `newtt`, `user0`, `lfo0|sin`, `rmp0|l4096`, `neg`. Their numeric values belong to the
 *    assembler and are NOT recorded here.
 */
import { CORE_REGISTERS, REGISTER_BITS, SFR_BY_NAME } from '../chip/datasheet.ts';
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

/** Special function register named in the datasheet. */
export function isSfr(name: string): boolean {
  return SFR_BY_NAME.has(name.toLowerCase());
}

/** CREG names from the datasheet (R0-R15, ACC32, FLAGS), lower case. */
const CREG_NAMES: ReadonlySet<string> = new Set(CORE_REGISTERS.map((r) => r.name.toLowerCase()));

/** Bit-field names from the datasheet, lower case. */
const BIT_NAMES: ReadonlySet<string> = new Set(
  REGISTER_BITS.flatMap((r) => r.fields.map((f) => f.name.toLowerCase())),
);

/**
 * Names used in the official examples that are not datasheet registers or bit names.
 * UNVERIFIED: assembler-defined constants/selectors; values unknown.
 */
export const OBSERVED_ASSEMBLER_NAMES: ReadonlySet<string> = new Set([
  'taplvl',
  'user0',
  'user1',
  'lfo0',
  'lfo1',
  'rmp0',
  'rmp1',
  'sin',
  'cos',
  'neg',
  'l4096',
]);

export type NameClass = 'creg' | 'mreg' | 'sfr' | 'bit' | 'assembler';

/** Classify a predefined name, or undefined if it is not predefined. */
export function classifyName(name: string): NameClass | undefined {
  const lower = name.toLowerCase();
  if (CREG_NAMES.has(lower)) return 'creg';
  if (isMreg(lower)) return 'mreg';
  if (SFR_BY_NAME.has(lower)) return 'sfr';
  if (BIT_NAMES.has(lower)) return 'bit';
  if (OBSERVED_ASSEMBLER_NAMES.has(lower)) return 'assembler';
  return undefined;
}

export function isPredefinedName(name: string): boolean {
  return classifyName(name) !== undefined;
}
