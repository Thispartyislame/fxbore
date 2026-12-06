/**
 * Operand conversion: engineering values -> instruction field bits, with range checks.
 *
 * Ranges and widths come from IS v1.2 pp.10-11 and each instruction's Encoding line.
 * Confirmed against the official assembler (golden files and test/probes):
 * - fractions: see fractionBits / s31Bits;
 * - computed integer operands drop any fractional part, a bare decimal literal is an error;
 * - SImm16 and Imm16 both accept -65536..65535 and store the low 16 bits (probes p21_addi_wide,
 *   p29_imm16_neg, e27-e29; `addi acc32, 40000` -> 0x9C40, `-40000` -> 0x63C0).
 */
import type { OperandKind } from '../isa/schema.ts';

export interface Converted {
  ok: true;
  bits: number;
}
export interface Rejected {
  ok: false;
  /** Beginner wording. */
  message: string;
  /** Expert wording. */
  detail: string;
}
export type ConvertResult = Converted | Rejected;

export interface NumericFormat {
  kind: OperandKind;
  /** Field width in bits. */
  width: number;
  /** Smallest and largest accepted engineering values. */
  min: number;
  max: number;
  /** Plain-language description of the range. */
  describe: string;
  source: string;
}

/**
 * Largest accepted fraction, for instruction fields and presets alike: the decimal 0.999999999534338 that
 * FXCoreCmdAsm prints in "allowed range for an S.31 of -1.0 to 0.999999999534338" (probes p15_s15_max,
 * p34_fraction_limit, e13_preset_max, e14_s15_max, e41_fraction_over_limit, e04_s15_one, e06_s7_one).
 * It is slightly below 1 - 2^-31: `0.9999999995343387` (= 1 - 2^-31 as a double) is rejected.
 * Residual difference: FXCoreCmdAsm compares the literal's decimal text, so `0.9999999995343381` is rejected
 * there but parses to the same double as the limit here and is accepted. compile() never writes such text.
 */
export const FRACTION_MAX = 0.999999999534338;

export const NUMERIC_FORMATS: Readonly<Partial<Record<OperandKind, NumericFormat>>> = {
  s15: {
    kind: 's15',
    width: 16,
    min: -1,
    max: FRACTION_MAX,
    describe: 'a fraction from -1.0 up to just under +1.0 (S.15)',
    source: 'IS v1.2 p.11, p.15',
  },
  s7: {
    kind: 's7',
    width: 8,
    min: -1,
    max: FRACTION_MAX,
    describe: 'a fraction from -1.0 up to just under +1.0 (S.7, steps of 1/128)',
    source: 'IS v1.2 p.11, p.19',
  },
  simm16: {
    kind: 'simm16',
    width: 16,
    min: -65536,
    max: 65535,
    describe:
      'a whole number from -32768 to 32767 (the assembler also takes -65536 to 65535 and keeps the low 16 bits)',
    source: 'IS v1.2 p.11, p.14',
  },
  imm16: {
    kind: 'imm16',
    width: 16,
    min: -65536,
    max: 65535,
    describe: 'a whole number from 0 to 65535 (0x0000-0xFFFF); -65536 to -1 keep their low 16 bits',
    source: 'IS v1.2 p.11, p.28',
  },
  imm5: {
    kind: 'imm5',
    width: 5,
    min: 0,
    max: 31,
    describe: 'a shift count from 0 to 31',
    source: 'IS v1.2 p.16',
  },
  addr: {
    kind: 'addr',
    width: 15,
    min: 0,
    max: 32767,
    describe: 'a delay-memory address from 0 to 32767',
    source: 'IS v1.2 p.9, p.26',
  },
  chrsel: {
    kind: 'chrsel',
    width: 4,
    min: 0,
    max: 15,
    describe: 'an LFO choice built from LFO0-LFO3, SIN or COS, and POS or NEG',
    source: 'IS v1.2 p.37, p.41',
  },
  pitchsel: {
    kind: 'pitchsel',
    width: 6,
    min: 0,
    max: 0x3f,
    describe: 'a ramp choice built from RMP0/RMP1, L512-L4096 and XF0-XF3',
    source: 'IS v1.2 p.37, p.42',
  },
  setsel: {
    kind: 'setsel',
    width: 6,
    min: 0,
    max: 0x3f,
    describe: 'USER0 or USER1 combined with a bit number 0-31, e.g. USER1|5',
    source: 'IS v1.2 p.38, p.42',
  },
};

/**
 * Official assembler rule, derived from all 20 golden files: the value is first converted to S.31 as
 * truncate(v * (2^31 - 1)), then arithmetically shifted right to the field width
 * (e.g. 0.25 -> 0x1FFF and 0.8 -> 0x6666 in S.15; 0.5 -> 0x3F and -0.6 -> 0xB3 in S.7).
 */
export function fractionBits(v: number, fracBits: number): number {
  const s31 = Math.trunc(v * (2 ** 31 - 1));
  return Math.floor(s31 / 2 ** (31 - fracBits)) & (2 ** (fracBits + 1) - 1);
}

/** Convert a numeric value for an operand of `kind`. `label` names the mnemonic for messages. */
export function convertNumeric(kind: OperandKind, value: number, mnemonic: string): ConvertResult {
  const fmt = NUMERIC_FORMATS[kind];
  if (!fmt) throw new Error(`convertNumeric: ${kind} is not a numeric operand`);
  const isFraction = kind === 's15' || kind === 's7';
  // Computed integer operands are truncated toward zero (golden prg00_small_reverb line 51:
  // `0.1*32767` -> 0x0CCC). A bare decimal literal is rejected earlier (see encoder, probe e01).
  const v = isFraction ? value : Math.trunc(value);
  if (!(v >= fmt.min && v <= fmt.max)) {
    const hint =
      isFraction && Math.abs(value) >= 1
        ? ' To multiply by more than 1, multiply by a smaller number and shift left afterwards (e.g. SLS), or keep the gain in a register.'
        : '';
    return {
      ok: false,
      message: `${String(value)} is out of range for ${mnemonic.toUpperCase()}: it needs ${fmt.describe}.${hint}`,
      detail: `Operand kind ${kind} (${fmt.width} bits) accepts ${fmt.min}..${String(fmt.max)}; got ${String(value)} (${fmt.source}).`,
    };
  }
  switch (kind) {
    case 's15':
      return { ok: true, bits: fractionBits(v, 15) };
    case 's7':
      return { ok: true, bits: fractionBits(v, 7) };
    case 'simm16':
    case 'imm16':
      return { ok: true, bits: v & 0xffff };
    default:
      return { ok: true, bits: v };
  }
}

/** Raw 32-bit value for a .creg/.mreg/.sreg preset (see presetRaw in encoder). */
export function s31Bits(v: number): ConvertResult {
  if (!(v >= -1 && v <= FRACTION_MAX)) {
    return {
      ok: false,
      message: `${String(v)} is too big for a register starting value: fractions must be from -1.0 up to just under +1.0.`,
      detail: `S.31 accepts -1.0 <= v <= 1 - 2^-31 (IS v1.2 p.45: ".creg r1 1.0 will error"; probe e13_preset_max).`,
    };
  }
  // Official assembler: truncate(value * (2^31 - 1)) (golden listings, e.g. .mreg 0.5 -> 0x3FFFFFFF).
  return { ok: true, bits: Math.trunc(v * (2 ** 31 - 1)) >>> 0 };
}
