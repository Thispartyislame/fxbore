/**
 * Deterministic random FXCore programs for differential testing against the official assembler.
 * Every fourth program is "bad": it may carry out-of-range operands, wrong register kinds, duplicate
 * or oversized presets, and SFRs used in the wrong direction. Our own code; no official text.
 */
import { SFRS } from '../../src/chip/datasheet.ts';
import type { OperandKind } from '../../src/isa/schema.ts';
import { ISA_TABLE } from '../../src/isa/table.ts';

export type Rng = () => number;

/** mulberry32: small, fast, deterministic. Returns [0, 1). */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;

const SFR_NAMES = SFRS.filter((s) => s.number !== null).map((s) => s.name);
const SREG_TARGETS = [
  'POT0_K',
  'POT3_K',
  'LFO0_F',
  'LFO2_F',
  'RAMP1_F',
  'MAXTEMPO',
  'TAPTEMPO',
  'TAPSTKRLD',
  'TAPDBRLD',
  'SWDBRLD',
  'PRGDBRLD',
  'OFLRLD',
];

function frac(r: Rng, bad: boolean): string {
  if (bad && r() < 0.3) return pick(r, ['1.0', '-1.5', '1.2', '2', '-1.0', '0.9999999999']);
  return (r() * 1.9999 - 1).toFixed(int(r, 1, 9));
}

function integer(r: Rng, lo: number, hi: number, bad: boolean, badValues: readonly string[]): string {
  if (bad && r() < 0.3) return pick(r, badValues);
  const v = int(r, lo, hi);
  return r() < 0.3 && v >= 0 ? `0x${v.toString(16).toUpperCase()}` : String(v);
}

function operand(kind: OperandKind, r: Rng, bad: boolean, isLast: boolean): string {
  switch (kind) {
    case 'creg':
      return bad && r() < 0.1 ? pick(r, ['flags', 'mr3', 'r16']) : pick(r, [`r${int(r, 0, 15)}`, 'acc32']);
    case 'cregna':
      return bad && r() < 0.2 ? pick(r, ['acc32', 'flags']) : `r${int(r, 0, 15)}`;
    case 'mreg':
      return `mr${bad && r() < 0.2 ? int(r, 128, 200) : int(r, 0, 127)}`;
    case 'sfr':
      return bad && r() < 0.1 ? pick(r, ['tapdbrld', 'r3', 'oflorld']) : pick(r, SFR_NAMES);
    case 'simm16':
      return integer(r, -32768, 32767, bad, ['40000', '-40000', '65535', '-65536', '65536', '-65537', '1.5']);
    case 'imm16':
      return integer(r, 0, 65535, bad, ['70000', '-5', '-65536', '-65537', '65536', '0.5']);
    case 'imm5':
      return integer(r, 0, 31, bad, ['32', '-1', '40']);
    case 's15':
    case 's7':
      return frac(r, bad);
    case 'addr':
      return bad && r() < 0.2
        ? pick(r, ['32768', '-1', 'buf+40000'])
        : pick(r, [
            `buf+${int(r, 0, 1023)}`,
            'buf',
            'buf#',
            'buf!',
            `line2+${int(r, 0, 99)}`,
            String(int(r, 0, 32767)),
          ]);
    case 'offset':
      return isLast && bad ? pick(r, ['done', 'nowhere']) : 'done';
    case 'chrsel':
      return [
        `lfo${int(r, 0, 3)}`,
        pick(r, ['sin', 'cos']),
        ...(r() < 0.5 ? ['neg'] : r() < 0.5 ? ['pos'] : []),
      ].join('|');
    case 'pitchsel': {
      const parts = [`rmp${int(r, 0, 1)}`];
      if (r() < 0.7) parts.push(pick(r, ['l512', 'l1024', 'l2048', 'l4096']));
      if (r() < 0.7) parts.push(pick(r, ['xf0', 'xf1', 'xf2', 'xf3']));
      if (bad && r() < 0.2) parts.push('2');
      return parts.join('|');
    }
    case 'setsel':
      return pick(r, ['user0', 'user1', `user0|${int(r, 0, 31)}`, `user1|${int(r, 0, 31)}`, 'user0|32']);
  }
}

function preset(r: Rng, bad: boolean): string {
  switch (int(r, 0, 2)) {
    case 0:
      return `.creg r${int(r, 0, 15)} ${pick(r, [frac(r, bad), String(int(r, -100, 100))])}`;
    case 1:
      return `.mreg mr${int(r, 0, 127)} ${pick(r, [frac(r, bad), `0x${int(r, 0, 0xffffffff).toString(16)}`, String(int(r, -100, 100))])}`;
    default: {
      const t = pick(r, SREG_TARGETS);
      const v = pick(r, [
        frac(r, bad),
        String(int(r, 0, 31)),
        String(int(r, -40, 40)),
        String(int(r, 0, 70000)),
      ]);
      return `.sreg ${t} ${v}`;
    }
  }
}

export function generateProgram(seed: number, n: number): string {
  const r = rng((seed * 1000003 + n) >>> 0);
  const bad = n % 4 === 3;
  const lines = [`; fuzz seed ${seed} program ${n}`, '.mem buf 1024', '.mem line2 100'];
  for (let i = int(r, 0, 4); i > 0; i--) lines.push(preset(r, bad));
  const count = int(r, 3, 12);
  for (let i = 0; i < count; i++) {
    const e = pick(r, ISA_TABLE);
    const ops = (e.encoding?.operands ?? []).map((o) => operand(o.kind, r, bad, i === count - 1));
    lines.push(`  ${e.mnemonic}${ops.length ? ' ' + ops.join(', ') : ''}`);
  }
  lines.splice(lines.length - 1, 0, 'done:');
  return lines.join('\n') + '\n';
}
