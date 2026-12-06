/**
 * FXCore ISA table.
 *
 * RULE ZERO: this table holds only mnemonic NAMES and operand COUNTS observed in the
 * official example programs (ftxnoize/FXCore Complete_FXC). Encodings, operand kinds, cycle
 * notes and summaries are null/unknown until the FXCore programmer's manual is available.
 * Every entry is `verified: false`. Do not fill `encoding` from any other source.
 */
import type { IsaEntry, OperandKind } from './schema.ts';

const OBSERVED = 'observed in ftxnoize/FXCore Complete_FXC examples (names and operand count only)';

/** [mnemonic, observed operand count] */
const OBSERVED_MNEMONICS: readonly (readonly [string, number])[] = [
  ['abs', 1],
  ['add', 2],
  ['addi', 2],
  ['adds', 2],
  ['addsi', 2],
  ['and', 2],
  ['andi', 2],
  ['apa', 2],
  ['apb', 2],
  ['apma', 2],
  ['apmb', 2],
  ['apra', 2],
  ['aprb', 2],
  ['chr', 2],
  ['clracc64', 0],
  ['cpy_cc', 2],
  ['cpy_cm', 2],
  ['cpy_cmx', 2],
  ['cpy_cs', 2],
  ['cpy_mc', 2],
  ['cpy_sc', 2],
  ['exp2', 1],
  ['interp', 2],
  ['jgez', 2],
  ['jmp', 1],
  ['jneg', 2],
  ['jnz', 2],
  ['jz', 2],
  ['log2', 1],
  ['machid', 2],
  ['machrr', 2],
  ['multri', 2],
  ['multrr', 2],
  ['neg', 1],
  ['or', 2],
  ['ori', 2],
  ['pitch', 2],
  ['rddel', 2],
  ['rddelx', 2],
  ['rddirx', 2],
  ['sat64', 1],
  ['set', 2],
  ['sl', 2],
  ['slr', 2],
  ['sls', 2],
  ['sr', 2],
  ['sra', 2],
  ['sub', 2],
  ['subs', 2],
  ['wrdel', 2],
  ['wrdirx', 2],
  ['wrdld', 2],
  ['xor', 2],
  ['xori', 2],
];

export const ISA_TABLE: readonly IsaEntry[] = OBSERVED_MNEMONICS.map(([mnemonic, arity]) => ({
  mnemonic,
  operands: Array.from({ length: arity }, (): OperandKind => 'unknown'),
  encoding: null,
  cycles: null,
  summary: null,
  verified: false,
  source: OBSERVED,
}));

const BY_MNEMONIC: ReadonlyMap<string, IsaEntry> = new Map(ISA_TABLE.map((e) => [e.mnemonic, e]));

export function lookupIsa(mnemonic: string): IsaEntry | undefined {
  return BY_MNEMONIC.get(mnemonic.toLowerCase());
}

/** true once every entry has an encoding taken from an official document. */
export function isIsaVerified(): boolean {
  return ISA_TABLE.every((e) => e.verified && e.encoding !== null);
}
