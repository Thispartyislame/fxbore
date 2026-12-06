/**
 * FXCore ISA table: all 72 instructions of "FX Core Instruction Set" v1.2 (Sept 2025).
 * Opcode byte = bits 31:24 of the `Encoding:` line of each instruction; operand placement from the
 * same line; arithmetic behaviour from the instruction's title/description. Summaries are ours.
 *
 * Errata noticed in IS v1.2 (the table follows the instruction headings and encodings):
 * - p.15 the ADDSI "Use:" line says ADDS; p.20 the MACHID "Use:" line says MACID;
 *   p.28 the WRDLD example omits the register.
 * - "CREGN" (APRA/APRB/APRRA/APRRB/APMA/APMB) is not defined in the notation table (p.11);
 *   we treat it as CREG. UNVERIFIED.
 */
import type { Arithmetic, IsaEntry, OperandKind, OperandSpec, WordField } from './schema.ts';

type Op = `${OperandKind}:${WordField}`;

function e(
  mnemonic: string,
  opcodeByte: number,
  page: number,
  ops: Op[],
  arithmetic: Arithmetic,
  summary: string,
): IsaEntry {
  const operands: OperandSpec[] = ops.map((o) => {
    const [kind, field] = o.split(':') as [OperandKind, WordField];
    return { kind, field };
  });
  return {
    mnemonic,
    operands: operands.map((o) => o.kind),
    encoding: { wordBits: 32, opcodeByte, operands },
    cycles: null,
    summary,
    arithmetic,
    verified: true,
    source: `IS v1.2 p.${page}`,
  };
}

const RR: Op[] = ['creg:R', 'creg:M'];
const NA_R: Op[] = ['cregna:R', 'creg:M'];

export const ISA_TABLE: readonly IsaEntry[] = [
  // Math operations (pp.14-21)
  e('abs', 0x00, 14, ['creg:R'], 'n/a', 'ACC32 = |reg|'),
  e('clracc64', 0x02, 14, [], 'n/a', 'ACC64 = 0'),
  e('addi', 0x04, 14, ['creg:R', 'simm16:M'], 'modulo', 'ACC32 = reg + signed 16-bit integer'),
  e('add', 0x06, 14, RR, 'modulo', 'ACC32 = X + Y (wraps)'),
  e('adds', 0x08, 14, RR, 'saturating', 'ACC32 = X + Y (saturates)'),
  e('addsi', 0x0a, 15, ['creg:R', 's15:M'], 'saturating', 'ACC32 = reg + S.15 constant'),
  e('sub', 0x0c, 15, RR, 'modulo', 'ACC32 = X - Y (wraps)'),
  e('subs', 0x0e, 15, RR, 'saturating', 'ACC32 = X - Y (saturates)'),
  e('sl', 0x10, 16, ['creg:R', 'imm5:M'], 'n/a', 'ACC32 = reg << n, logical'),
  e('slr', 0x12, 16, RR, 'n/a', 'ACC32 = X << Y[4:0], logical'),
  e('sls', 0x14, 16, ['creg:R', 'imm5:M'], 'saturating', 'ACC32 = reg << n, saturating'),
  e('slsr', 0x16, 16, RR, 'saturating', 'ACC32 = X << Y[4:0], saturating'),
  e('sr', 0x18, 17, ['creg:R', 'imm5:M'], 'n/a', 'ACC32 = reg >> n, zero fill'),
  e('srr', 0x1a, 17, RR, 'n/a', 'ACC32 = X >> Y[4:0], zero fill'),
  e('sra', 0x1c, 17, ['creg:R', 'imm5:M'], 'n/a', 'ACC32 = reg >> n, sign fill'),
  e('srar', 0x1e, 17, RR, 'n/a', 'ACC32 = X >> Y[4:0], sign fill'),
  e('macrr', 0x20, 18, RR, 'saturating', 'ACC64 += X * Y (S.63)'),
  e('macri', 0x22, 18, ['creg:R', 's15:M'], 'saturating', 'ACC64 += reg * S.15 constant (S.63)'),
  e('macrd', 0x24, 18, ['creg:R', 'addr:M'], 'saturating', 'ACC64 += reg * delay[addr] (S.63)'),
  e('macid', 0x26, 19, ['s7:R', 'addr:M'], 'saturating', 'ACC64 += S.7 constant * delay[addr] (S.63)'),
  e('machrr', 0x28, 19, RR, 'saturating', 'ACC64 += X * (Y >> 3) (S3.60)'),
  e('machri', 0x2a, 19, ['creg:R', 's15:M'], 'saturating', 'ACC64 += reg * (S.15 >> 3) (S3.60)'),
  e('machrd', 0x2c, 20, ['creg:R', 'addr:M'], 'saturating', 'ACC64 += reg * (delay[addr] >> 3) (S3.60)'),
  e('machid', 0x2e, 20, ['s7:R', 'addr:M'], 'saturating', 'ACC64 += S.7 * (delay[addr] >> 3) (S3.60)'),
  e('multrr', 0x30, 20, RR, 'saturating', 'ACC32 = top 32 bits of X * Y'),
  e('multri', 0x32, 21, ['creg:R', 's15:M'], 'saturating', 'ACC32 = top 32 bits of reg * S.15 constant'),
  e('neg', 0x34, 21, ['creg:R'], 'saturating', 'ACC32 = -reg'),
  e('log2', 0x36, 21, ['creg:R'], 'n/a', 'ACC32 = log2|reg| in S5.26'),
  e('exp2', 0x38, 21, ['creg:R'], 'n/a', 'ACC32 = 2^reg, reg in S5.26 (negative)'),
  // Copy operations (pp.23-24)
  e('cpy_cc', 0x60, 23, NA_R, 'n/a', 'X = Y'),
  e('cpy_cm', 0x62, 23, ['cregna:R', 'mreg:M'], 'n/a', 'reg = MREG'),
  e('cpy_cs', 0x64, 23, ['cregna:R', 'sfr:M'], 'n/a', 'reg = SFR'),
  e('cpy_mc', 0x66, 23, ['mreg:M', 'creg:R'], 'n/a', 'MREG = reg'),
  e('cpy_sc', 0x68, 24, ['sfr:M', 'creg:R'], 'n/a', 'SFR = reg'),
  e('cpy_cmx', 0x6a, 24, NA_R, 'n/a', 'X = MREG[Y[6:0]]'),
  // Load/store operations (pp.26-28)
  e('rdacc64u', 0x80, 26, ['cregna:R'], 'n/a', 'reg = ACC64[63:32]'),
  e('rdacc64l', 0x82, 26, ['cregna:R'], 'n/a', 'reg = ACC64[31:0]'),
  e('ldacc64u', 0x84, 26, ['creg:R'], 'n/a', 'ACC64[63:32] = reg'),
  e('ldacc64l', 0x86, 26, ['creg:R'], 'n/a', 'ACC64[31:0] = reg'),
  e('rddel', 0x88, 26, ['cregna:R', 'addr:M'], 'n/a', 'reg = delay[addr]'),
  e('wrdel', 0x8a, 27, ['addr:M', 'creg:R'], 'n/a', 'delay[addr] = reg[31:16]'),
  e('rddelx', 0x8c, 27, NA_R, 'n/a', 'X = delay[Y[14:0] + counter]'),
  e('wrdelx', 0x8e, 27, RR, 'n/a', 'delay[X[14:0] + counter] = Y[31:16]'),
  e('rddirx', 0x90, 27, NA_R, 'n/a', 'X = delay[Y[14:0]] (absolute)'),
  e('wrdirx', 0x92, 28, RR, 'n/a', 'delay[X[14:0]] = Y[31:16] (absolute)'),
  e('sat64', 0x94, 28, ['cregna:R'], 'saturating', 'reg = ACC64[63:32] << 3, saturated'),
  e('wrdld', 0x96, 28, ['cregna:R', 'imm16:M'], 'n/a', 'reg = imm16 << 16'),
  // Logic operations (pp.30-33)
  e('inv', 0xa0, 30, ['creg:R'], 'n/a', 'ACC32 = ~reg'),
  e('or', 0xa2, 30, RR, 'n/a', 'ACC32 = X | Y'),
  e('ori', 0xa4, 30, ['creg:R', 'imm16:M'], 'n/a', 'ACC32 = reg | imm16'),
  e('and', 0xa6, 30, RR, 'n/a', 'ACC32 = X & Y'),
  e('andi', 0xa8, 31, ['creg:R', 'imm16:M'], 'n/a', 'ACC32 = reg & imm16'),
  e('xor', 0xaa, 31, RR, 'n/a', 'ACC32 = X ^ Y'),
  e('xori', 0xac, 31, ['creg:R', 'imm16:M'], 'n/a', 'ACC32 = reg ^ imm16'),
  e('jgez', 0xae, 31, ['creg:R', 'offset:M'], 'n/a', 'jump forward if reg >= 0'),
  e('jneg', 0xb0, 32, ['creg:R', 'offset:M'], 'n/a', 'jump forward if reg < 0'),
  e('jnz', 0xb2, 32, ['creg:R', 'offset:M'], 'n/a', 'jump forward if reg != 0'),
  e('jz', 0xb4, 32, ['creg:R', 'offset:M'], 'n/a', 'jump forward if reg == 0'),
  e('jzc', 0xb6, 32, ['creg:R', 'offset:M'], 'n/a', 'jump forward if sign(reg) != sign(ACC32)'),
  e('jmp', 0xb8, 33, ['offset:M'], 'n/a', 'jump forward'),
  // Extended operations (pp.35-38)
  e('apa', 0xc0, 35, ['s7:R', 'addr:M'], 'n/a', 'all-pass part 1, fixed coefficient'),
  e('apb', 0xc2, 35, ['s7:R', 'addr:M'], 'n/a', 'all-pass part 2, fixed coefficient'),
  e('apra', 0xc4, 35, ['creg:R', 'addr:M'], 'n/a', 'all-pass part 1, coefficient in register'),
  e('aprb', 0xc6, 36, ['creg:R', 'addr:M'], 'n/a', 'all-pass part 2, coefficient in register'),
  e('aprra', 0xc8, 36, RR, 'n/a', 'all-pass part 1, coefficient and address in registers'),
  e('aprrb', 0xca, 36, RR, 'n/a', 'all-pass part 2, coefficient and address in registers'),
  e('apma', 0xcc, 36, ['creg:R', 'mreg:M'], 'n/a', 'all-pass part 1, one-sample delay in MREG'),
  e('apmb', 0xce, 37, ['creg:R', 'mreg:M'], 'n/a', 'all-pass part 2, one-sample delay in MREG'),
  e('chr', 0xd0, 37, ['chrsel:R', 'addr:M'], 'n/a', 'chorus read from a delay block'),
  e('pitch', 0xd2, 37, ['pitchsel:R', 'addr:M'], 'n/a', 'pitch shift through a delay block'),
  e('set', 0xd4, 38, ['setsel:M', 'creg:R'], 'n/a', 'USERn pin = bit N of reg'),
  e('interp', 0xd6, 38, ['creg:R', 'addr:M'], 'n/a', 'linear interpolation between two delay samples'),
];

const BY_MNEMONIC: ReadonlyMap<string, IsaEntry> = new Map(ISA_TABLE.map((x) => [x.mnemonic, x]));
const BY_OPCODE: ReadonlyMap<number, IsaEntry> = new Map(
  ISA_TABLE.map((x) => [x.encoding?.opcodeByte ?? -1, x]),
);

export function lookupIsa(mnemonic: string): IsaEntry | undefined {
  return BY_MNEMONIC.get(mnemonic.toLowerCase());
}

export function lookupOpcode(opcodeByte: number): IsaEntry | undefined {
  return BY_OPCODE.get(opcodeByte);
}

/** true when every entry has an encoding from an official document. */
export function isIsaVerified(): boolean {
  return ISA_TABLE.every((x) => x.verified && x.encoding !== null);
}
