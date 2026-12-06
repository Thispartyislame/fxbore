/**
 * Facts taken from the official FXCore datasheet, FXCore_DS_V1 (©2020 Experimental Noize).
 * Page numbers refer to that document. Values are restated in our own words; nothing here is
 * copied text. Anything the datasheet does not state is marked `verified: false`.
 *
 * NOT in this file (still unknown, needs the "FXCore Instruction Set" document): opcodes,
 * instruction encodings, operand field layouts, INSCLK cost per instruction, saturation rules.
 */
import type { FixedFormat } from '@fxstudio/contracts';

export const DS = 'DS_V1';
const p = (page: number | string): string => `${DS} p.${page}`;

// ---------------------------------------------------------------------------------------------
// Core registers (CREGs) and their 5-bit register-field encodings (DS_V1 p.10)
// ---------------------------------------------------------------------------------------------

export interface CoreRegisterInfo {
  name: string;
  /** 5-bit CREG field value. */
  encoding: number;
  access: 'R' | 'RW';
  note?: string;
  verified: true;
  source: string;
}

export const CORE_REGISTERS: readonly CoreRegisterInfo[] = [
  ...Array.from({ length: 16 }, (_, i): CoreRegisterInfo => ({
    name: `R${i}`,
    encoding: i,
    access: 'RW',
    ...(i === 15 ? { note: 'also PARAM0 for some extended operations' } : {}),
    verified: true,
    source: p(10),
  })),
  { name: 'ACC32', encoding: 0b10000, access: 'RW', note: 'ALU result', verified: true, source: p(10) },
  {
    name: 'FLAGS',
    encoding: 0b10001,
    access: 'R',
    note: 'status bits, read only',
    verified: true,
    source: p(10),
  },
];

// ---------------------------------------------------------------------------------------------
// Special function registers (SFRs)
// ---------------------------------------------------------------------------------------------

export interface SfrInfo {
  name: string;
  /** SFR number from the block diagrams; null where the datasheet gives none. */
  number: number | null;
  /** R = read only, W = write only, RW = read/write. Null where not stated. */
  access: 'R' | 'W' | 'RW' | null;
  /** Can only be set in the program header with `.sreg`, not by program code. */
  sregOnly: boolean;
  verified: true;
  source: string;
}

const sfr = (
  name: string,
  number: number | null,
  access: SfrInfo['access'],
  page: number,
  sregOnly = false,
): SfrInfo => ({ name, number, access, sregOnly, verified: true, source: p(page) });

export const SFRS: readonly SfrInfo[] = [
  ...[0, 1, 2, 3].map((n) => sfr(`IN${n}`, n, 'R', 15)),
  ...[0, 1, 2, 3].map((n) => sfr(`OUT${n}`, 4 + n, 'W', 15)),
  sfr('PIN', 8, 'R', 18),
  sfr('SWITCH', 9, 'R', 18),
  ...[0, 1, 2, 3, 4, 5].map((n) => sfr(`POT${n}_K`, 10 + n, 'RW', 21)),
  ...[0, 1, 2, 3, 4, 5].map((n) => sfr(`POT${n}`, 16 + n, 'R', 21)),
  ...[0, 1, 2, 3, 4, 5].map((n) => sfr(`POT${n}_SMTH`, 22 + n, 'R', 21)),
  ...[0, 1, 2, 3].map((n) => sfr(`LFO${n}_F`, 28 + n, 'RW', 13)),
  sfr('RAMP0_F', 32, 'RW', 13),
  sfr('RAMP1_F', 33, 'RW', 13),
  ...[0, 1, 2, 3].flatMap((n) => [
    sfr(`LFO${n}_S`, 34 + 2 * n, 'R', 13),
    sfr(`LFO${n}_C`, 35 + 2 * n, 'R', 13),
  ]),
  sfr('RAMP0_R', 42, 'R', 13),
  sfr('RAMP1_R', 43, 'R', 13),
  sfr('MAXTEMPO', 44, 'RW', 17),
  sfr('TAPTEMPO', 45, 'R', 17),
  // Numbers 46-48 are given in IS v1.2 p.41 (the datasheet names them without numbers).
  { ...sfr('SAMPLECNT', 46, 'R', 22), source: 'IS v1.2 p.41; DS_V1 p.22' },
  { ...sfr('NOISE', 47, 'R', 22), source: 'IS v1.2 p.41; DS_V1 p.22' },
  { ...sfr('BOOTSTAT', 48, 'R', 12), source: 'IS v1.2 p.41; DS_V1 p.12' },
  // Header-only configuration registers: settable with .sreg, not readable or writable by code
  // (IS v1.2 p.41). They have no SFR number.
  { ...sfr('TAPSTKRLD', null, null, 17, true), source: 'IS v1.2 p.41; DS_V1 p.17' },
  { ...sfr('TAPDBRLD', null, null, 17, true), source: 'IS v1.2 p.41; DS_V1 p.17' },
  { ...sfr('SWDBRLD', null, null, 18, true), source: 'IS v1.2 p.41; DS_V1 p.18' },
  { ...sfr('PRGDBRLD', null, null, 8, true), source: 'IS v1.2 p.41; DS_V1 p.8' },
  // The IS reserved-word list (the assembler's names) spells it OFLRLD; the datasheet (p.16) says
  // OFLORLD. We accept OFLRLD; OFLORLD is an alias that gets a warning (see SFR_ALIASES).
  { ...sfr('OFLRLD', null, null, 16, true), source: 'IS v1.2 p.41; DS_V1 p.16 (spelled OFLORLD)' },
];

export const SFR_BY_NAME: ReadonlyMap<string, SfrInfo> = new Map(SFRS.map((s) => [s.name.toLowerCase(), s]));

/** SFRs that a `.sreg` directive may preset ("Settable" column, IS v1.2 pp.40-41). */
const SREG_SETTABLE = new Set([
  ...[0, 1, 2, 3, 4, 5].map((n) => `pot${n}_k`),
  ...[0, 1, 2, 3].map((n) => `lfo${n}_f`),
  'ramp0_f',
  'ramp1_f',
  'maxtempo',
  'taptempo',
  'tapstkrld',
  'tapdbrld',
  'swdbrld',
  'prgdbrld',
  'oflrld',
]);

export function isSregSettable(name: string): boolean {
  return SREG_SETTABLE.has(name.toLowerCase());
}

/** Alternate spellings: alias (lower case) -> canonical SFR name. */
export const SFR_ALIASES: ReadonlyMap<string, string> = new Map([['oflorld', 'OFLRLD']]);

// ---------------------------------------------------------------------------------------------
// Bit fields
// ---------------------------------------------------------------------------------------------

export interface BitField {
  name: string;
  /** Lowest bit. */
  bit: number;
  /** Width in bits (default 1). */
  width?: number;
  meaning: string;
}

export interface RegisterBits {
  register: string;
  fields: BitField[];
  verified: true;
  source: string;
}

const range = (count: number, f: (i: number) => BitField): BitField[] =>
  Array.from({ length: count }, (_, i) => f(i));

export const REGISTER_BITS: readonly RegisterBits[] = [
  {
    register: 'FLAGS',
    source: p(11),
    verified: true,
    fields: [
      { name: 'TAPDB', bit: 0, meaning: 'debounced tap level, 0 while pressed' },
      { name: 'TAPPE', bit: 1, meaning: 'tap press event' },
      { name: 'TAPRE', bit: 2, meaning: 'tap release event' },
      { name: 'NEWTT', bit: 3, meaning: 'new value in TAPTEMPO' },
      { name: 'TAPSTKY', bit: 4, meaning: 'tap held longer than TAPSTKRLD' },
      { name: 'TB2nTB1', bit: 5, meaning: '0 = tap 1 event, 1 = tap 2 event' },
      ...range(4, (i) => ({ name: `IN${i}OFLO`, bit: 8 + i, meaning: `input ${i} clip` })),
      ...range(4, (i) => ({ name: `OUT${i}OFLO`, bit: 12 + i, meaning: `output ${i} overflow` })),
    ],
  },
  {
    register: 'PIN',
    source: p(19),
    verified: true,
    fields: [
      ...range(5, (i) => ({ name: `SW${i}`, bit: i, meaning: `switch ${i} raw level` })),
      { name: 'ENABLE', bit: 5, meaning: 'ENABLE pin raw level' },
      { name: 'TAP', bit: 6, meaning: 'TAP pin raw level' },
    ],
  },
  {
    register: 'SWITCH',
    source: p(19),
    verified: true,
    fields: [
      ...range(5, (i) => ({ name: `SW${i}DB`, bit: i, meaning: `switch ${i} debounced level` })),
      ...range(5, (i) => ({ name: `SW${i}RE`, bit: 5 + i, meaning: `switch ${i} released (one sample)` })),
      ...range(5, (i) => ({ name: `SW${i}PE`, bit: 10 + i, meaning: `switch ${i} pressed (one sample)` })),
      { name: 'ENABLEDB', bit: 15, meaning: 'ENABLE pin debounced level' },
    ],
  },
  {
    register: 'BOOTSTAT',
    source: p(12),
    verified: true,
    fields: [
      { name: 'PLLRANGE0', bit: 0, meaning: 'PLL range pin 0' },
      { name: 'PLLRANGE1', bit: 1, meaning: 'PLL range pin 1' },
      { name: 'MNS', bit: 2, meaning: '1 = master mode' },
      ...range(7, (i) => ({ name: `I2CA${i}`, bit: 3 + i, meaning: `I2C address pin ${i}` })),
      ...range(16, (i) => ({ name: `PR${i}`, bit: 16 + i, meaning: `slot ${i} holds a program` })),
    ],
  },
];

// ---------------------------------------------------------------------------------------------
// Fixed-point formats (ADR-002)
// ---------------------------------------------------------------------------------------------

export const FIXED_FORMATS: readonly (FixedFormat & { source: string })[] = [
  // CREGs, MREGs, IN/OUT, LFO outputs (-1.0..+1.0).
  { name: 'S.31', signed: true, intBits: 0, fracBits: 31, wordBits: 32, verified: true, source: p('10, 13') },
  // MAC mode 1 product/accumulator.
  { name: 'S.63', signed: true, intBits: 0, fracBits: 63, wordBits: 64, verified: true, source: p(10) },
  // MAC mode 2 accumulator, headroom to +/-8.0.
  { name: 'S3.60', signed: true, intBits: 3, fracBits: 60, wordBits: 64, verified: true, source: p(10) },
];

/** Other numeric facts. */
export const MISC_FACTS = {
  /** Delay memory stores the top 16 bits of ACC32. */
  delayWordBits: { value: 16, verified: true, source: p(10) },
  /** POTn raw 12-bit value occupies bits 30..19; bit 31 and 18..0 read as 0. */
  potRawBits: { value: { msb: 30, lsb: 19 }, verified: true, source: p(21) },
  /** POTn_K is a 5-bit smoothing shift: smth += (raw - smth) >> K, every sample. */
  potKBits: { value: 5, verified: true, source: p('21-22') },
  /** Pot ADC sample rate (approximate). */
  potSampleRateHz: { value: 2000, verified: true, source: p(22) },
} as const;

// ---------------------------------------------------------------------------------------------
// Coefficient formulas (DS_V1 p.13-14). Return real numbers: how the assembler rounds them
// into register bits is UNVERIFIED (assembler guide).
// ---------------------------------------------------------------------------------------------

/** LFOn_F value for an LFO frequency of `hz` at sample rate `fs` (p.13). Designed for 0-20 Hz. */
export function lfoFrequencyCoefficient(hz: number, fs: number): number {
  return ((2 ** 31 - 1) * (2 * Math.PI * hz)) / fs;
}

/** RAMPn_F value for a plain ramp at `hz` (p.14). */
export function rampFrequencyCoefficient(hz: number, fs: number): number {
  return (hz / fs) * 2 ** 32;
}

export type PitchDelayLength = 512 | 1024 | 2048 | 4096;

/** RAMPn_F value to shift pitch by `octaves` (positive = up, negative = down) with delay length L (p.14). */
export function pitchShiftCoefficient(octaves: number, length: PitchDelayLength): number {
  const scale = 512 / length;
  if (octaves >= 0) return -(2 ** 23) * (2 ** octaves - 1) * scale;
  const n = -octaves;
  return 2 ** 23 * (1 - 1 / 2 ** n) * scale;
}
