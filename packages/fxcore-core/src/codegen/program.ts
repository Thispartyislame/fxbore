/**
 * IR -> flat program model used by the allocator and the renderer.
 *
 * Every IR line becomes one `PLine` with a global position. Operands keep their IR form ({ sym }, { phys },
 * { imm }, { label }); `resolveSym` says what a symbol (or an ADR-013 sub-symbol) refers to. Facts used:
 * - which operand an instruction writes: the CREGNA operand (IS v1.2 p.11: "core register except FLAGS",
 *   used only for destinations; see isa/table.ts);
 * - R15 is PARAM0 and is overwritten or read by CHR and the all-pass instructions APA, APB, APRA, APRB, APRRA,
 *   APRRB, APMA, APMB (IS v1.2 pp.35-37), so it is never allocated in a program that uses any of them;
 * - jumps only go forward (IS v1.2 pp.31-33).
 */
import type { IR, IRInstance, Operand, ResourceRequest } from '@fxstudio/contracts';
import { lookupIsa } from '../isa/table.ts';

export interface Decl {
  sym: string;
  req: ResourceRequest;
  /** Index of the declaring instance; -1 for symbols the allocator itself creates (spills). */
  inst: number;
  /** Global declaration order (ADR-005 tie breaker). */
  order: number;
}

export type PLine =
  | { kind: 'op'; inst: number; op: string; args: Operand[]; comment?: string; synthetic?: string }
  | { kind: 'comment'; inst: number; text: string }
  | { kind: 'raw'; inst: number; text: string; syms: string[] };

export interface Program {
  lines: PLine[];
  /** [first, last] line index of each instance (last < first for an instance without lines). */
  ranges: Array<[number, number]>;
}

/** Sub-symbol suffixes of ADR-013 / ir.ts. */
export type LfoPart = 'sel' | 'cos' | 'S' | 'C' | 'F';
export type RampPart = 'sel' | 'R' | 'F';

export type Resolved =
  | { cls: 'coreReg' | 'mreg' | 'delay'; sym: string }
  | { cls: 'sineLfo'; sym: string; part: LfoPart }
  | { cls: 'rampLfo'; sym: string; part: RampPart };

const LFO_SUFFIX: Record<string, LfoPart> = { S: 'S', C: 'C', F: 'F', COS: 'cos' };
const RAMP_SUFFIX: Record<string, RampPart> = { R: 'R', F: 'F' };

export function resolveSym(decls: ReadonlyMap<string, Decl>, sym: string): Resolved | undefined {
  const d = decls.get(sym);
  if (d) {
    const cls = d.req.cls;
    if (cls === 'sineLfo') return { cls, sym, part: 'sel' };
    if (cls === 'rampLfo') return { cls, sym, part: 'sel' };
    return { cls, sym };
  }
  const dot = sym.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const base = decls.get(sym.slice(0, dot));
  const suffix = sym.slice(dot + 1);
  if (base?.req.cls === 'sineLfo' && LFO_SUFFIX[suffix]) {
    return { cls: 'sineLfo', sym: base.sym, part: LFO_SUFFIX[suffix] };
  }
  if (base?.req.cls === 'rampLfo' && RAMP_SUFFIX[suffix]) {
    return { cls: 'rampLfo', sym: base.sym, part: RAMP_SUFFIX[suffix] };
  }
  return undefined;
}

/** Placeholders in Raw ASM lines: `{{local}}` -> `${nodeId}::${local}`. */
export const RAW_PLACEHOLDER = /\{\{\s*([^}\s]+)\s*\}\}/g;

export function rawSyms(inst: IRInstance, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(RAW_PLACEHOLDER)) out.push(`${inst.nodeId}::${m[1] as string}`);
  return out;
}

export function buildProgram(ir: IR): Program {
  const lines: PLine[] = [];
  const ranges: Array<[number, number]> = [];
  ir.instances.forEach((inst, i) => {
    const first = lines.length;
    for (const l of inst.code) {
      if ('op' in l) {
        const line: PLine = { kind: 'op', inst: i, op: l.op.toLowerCase(), args: l.args };
        if (l.comment !== undefined) line.comment = l.comment;
        lines.push(line);
      } else if ('raw' in l) lines.push({ kind: 'raw', inst: i, text: l.raw, syms: rawSyms(inst, l.raw) });
      else lines.push({ kind: 'comment', inst: i, text: l.comment });
    }
    ranges.push([first, lines.length - 1]);
  });
  return { lines, ranges };
}

export const JUMP_OPS: ReadonlySet<string> = new Set(['jgez', 'jneg', 'jnz', 'jz', 'jzc', 'jmp']);

/** Instructions that use R15 as PARAM0 (IS v1.2 pp.35-37). */
export const PARAM0_OPS: ReadonlySet<string> = new Set([
  'chr',
  'apa',
  'apb',
  'apra',
  'aprb',
  'aprra',
  'aprrb',
  'apma',
  'apmb',
]);

const R15_TEXT = /(^|[^a-z0-9_])r15([^a-z0-9_]|$)/i;
const PARAM0_TEXT = /^\s*(chr|apa|apb|apra|aprb|aprra|aprrb|apma|apmb)\b/i;

/** Does the program touch R15 (directly, or through an instruction that uses PARAM0)? */
export function usesR15(p: Program): string | undefined {
  for (const l of p.lines) if (l.kind === 'op' && PARAM0_OPS.has(l.op)) return l.op.toUpperCase();
  for (const l of p.lines) {
    if (l.kind === 'op') {
      if (l.args.some((a) => 'phys' in a && a.phys.toLowerCase() === 'r15'))
        return 'a block that writes R15 directly';
    } else if (l.kind === 'raw') {
      const t = l.text.replace(/;.*$/, '').replace(/\/\/.*$/, '');
      if (PARAM0_TEXT.test(t)) return 'a Raw ASM all-pass or chorus instruction';
      if (R15_TEXT.test(t)) return 'R15 in Raw ASM';
    }
  }
  return undefined;
}

/** Is operand `i` of `op` written (a CREGNA destination, or the MREG of CPY_MC / APMB)? */
export function isWrite(op: string, i: number): boolean {
  const e = lookupIsa(op);
  if (!e) return false;
  if (e.operands[i] === 'cregna') return true;
  return (op === 'cpy_mc' && i === 0) || (op === 'apmb' && i === 1);
}
