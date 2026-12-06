/**
 * Disassembler: 32-bit words -> canonical FXCore source that `parseFxc` + `encodeProgram` turn back
 * into the same words. Field layouts from IS v1.2 (see isa/table.ts). Jump targets become labels
 * `L_<index>`; delay addresses are printed as plain numbers (block names are not in the words).
 */
import type { Diagnostic } from '@fxstudio/contracts';
import { SFRS } from '../chip/datasheet.ts';
import type { OperandKind } from '../isa/schema.ts';
import { lookupOpcode } from '../isa/table.ts';
import { FRACTION_MAX, fractionBits } from './operands.ts';

/** Bits each operand kind occupies, LSB aligned within its field. */
export const OPERAND_WIDTH: Readonly<Record<OperandKind, number>> = {
  creg: 5,
  cregna: 5,
  mreg: 7,
  sfr: 6,
  simm16: 16,
  imm16: 16,
  imm5: 5,
  s15: 16,
  s7: 8,
  addr: 15,
  offset: 12,
  chrsel: 4,
  pitchsel: 6,
  setsel: 6,
};

const SFR_BY_NUMBER = new Map(SFRS.filter((s) => s.number !== null).map((s) => [s.number as number, s.name]));

const CREG = (n: number): string | undefined =>
  n < 16 ? `R${n}` : n === 16 ? 'ACC32' : n === 17 ? 'FLAGS' : undefined;

/** Shortest decimal that the assembler's conversion (fractionBits) maps back to `raw`. */
export function fractionText(raw: number, fracBits: number): string {
  const step = 2 ** (31 - fracBits);
  const mid = (signed(raw, fracBits + 1) * step + step / 2) / (2 ** 31 - 1);
  for (let digits = 1; digits <= 17; digits++) {
    const v = Number(mid.toPrecision(digits));
    if (v >= -1 && v <= FRACTION_MAX && fractionBits(v, fracBits) === raw) return String(v);
  }
  return String(mid);
}

const signed = (v: number, bits: number): number => (v >= 2 ** (bits - 1) ? v - 2 ** bits : v);

export interface DisassembleResult {
  text: string;
  diagnostics: Diagnostic[];
}

function decodeOperand(kind: OperandKind, v: number, pc: number, labels: Set<number>): string | undefined {
  switch (kind) {
    case 'creg':
      return CREG(v);
    case 'cregna':
      return v === 17 ? undefined : CREG(v);
    case 'mreg':
      return `MR${v}`;
    case 'sfr':
      return SFR_BY_NUMBER.get(v);
    case 'simm16':
      return String(signed(v, 16));
    case 'imm16':
      return `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
    case 'imm5':
    case 'addr':
      return String(v);
    case 's15':
      return fractionText(v, 15);
    case 's7':
      return fractionText(v, 7);
    case 'offset':
      // OFFSET = target - pc - 1 (golden listings; probe p13_jumps: `jmp` to the next line is 0).
      labels.add(pc + 1 + v);
      return `L_${pc + 1 + v}`;
    case 'chrsel':
      return `LFO${(v >> 1) & 3}|${v & 1 ? 'COS' : 'SIN'}|${v & 8 ? 'NEG' : 'POS'}`;
    case 'pitchsel':
      // Bit 1 is unused by the IS (p.37) but the official assembler encodes it as written (probe p32).
      return `RMP${v & 1}|L${512 << ((v >> 2) & 3)}|XF${(v >> 4) & 3}${v & 2 ? '|2' : ''}`;
    case 'setsel':
      return `USER${(v >> 5) & 1}|${v & 31}`;
  }
}

export function disassembleWords(words: ArrayLike<number>): DisassembleResult {
  const diagnostics: Diagnostic[] = [];
  const labels = new Set<number>();
  const lines: string[] = [];
  for (let pc = 0; pc < words.length; pc++) {
    const w = (words[pc] as number) >>> 0;
    const hex = `0x${w.toString(16).toUpperCase().padStart(8, '0')}`;
    const entry = lookupOpcode(w >>> 24);
    const bad = (why: string): void => {
      lines.push(`; ${hex} cannot be disassembled: ${why}`);
      diagnostics.push({
        severity: 'error',
        code: 'DISASM_INVALID_WORD',
        message: `Instruction ${pc} (${hex}) is not a valid FXCore instruction.`,
        detail: why,
        line: pc + 1,
      });
    };
    if (!entry?.encoding) {
      bad(`no instruction has opcode byte 0x${(w >>> 24).toString(16)}`);
      continue;
    }
    const fields = { R: (w >>> 16) & 0xff, M: w & 0xffff };
    const used = { R: 0, M: 0 };
    const ops: string[] = [];
    let ok = true;
    for (const op of entry.encoding.operands) {
      const mask = 2 ** OPERAND_WIDTH[op.kind] - 1;
      used[op.field] |= mask;
      const text = decodeOperand(op.kind, fields[op.field] & mask, pc, labels);
      if (text === undefined) ok = false;
      else ops.push(text);
    }
    if (!ok) {
      bad(`an operand field of ${entry.mnemonic} holds a value with no meaning`);
      continue;
    }
    if (fields.R & ~used.R || fields.M & ~used.M) {
      bad(`unused bits of ${entry.mnemonic} are not zero`);
      continue;
    }
    lines.push(ops.length ? `${entry.mnemonic} ${ops.join(', ')}` : entry.mnemonic);
  }
  // Insert labels (instruction lines are 1:1 with pc).
  const out: string[] = [];
  for (let pc = 0; pc <= lines.length; pc++) {
    if (labels.has(pc)) out.push(`L_${pc}:`);
    const l = lines[pc];
    if (l !== undefined) out.push(l);
  }
  return { text: out.join('\n') + '\n', diagnostics };
}
