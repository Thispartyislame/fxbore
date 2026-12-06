/**
 * Register allocation (ADR-005: deterministic; first fit, lowest index).
 *
 * Core registers: R0-R15 (IS v1.2 p.9; ACC32 and FLAGS are not allocatable). Values are grouped in "units"
 * that share one physical register:
 * - `persistent` units hold state between samples and own their register for the whole program;
 * - `wire` and `sample` units are live from their first to their last reference (instruction positions,
 *   in program order). Two units may share a register when these intervals do not overlap; an instruction
 *   that ends one interval and starts another still counts as an overlap, so a register is never read and
 *   written by two different values in one instruction;
 * - in an instance with a jump or a Raw ASM line, every interval touching it is stretched over the whole
 *   instance (a jump may skip a write).
 *
 * When the core registers run out, persistent units are moved to MREGs ("spilled"). This is correct per
 * IS v1.2 p.23: CPY_CM copies an MREG to a core register and CPY_MC copies a core register to an MREG, and
 * MREGs keep their value between samples like core registers (IS v1.2 p.9). Each instance that uses a
 * spilled value gets `CPY_CM tmp, MRk` before its first use (only if it reads the value before writing it)
 * and `CPY_MC MRk, tmp` after its last write, with `tmp` a short-lived core register.
 */
import type { PLine, Program } from './program.ts';
import { isWrite, JUMP_OPS } from './program.ts';
import type { Decl } from './program.ts';

export interface Ref {
  pos: number;
  write: boolean;
  inst: number;
  raw: boolean;
}

export interface Unit {
  id: string;
  syms: string[];
  persistent: boolean;
  pin?: number;
  order: number;
  /** Instances whose code references the unit. */
  insts: number[];
}

export const INF = Number.MAX_SAFE_INTEGER;

/** Collect core-register / MREG references by symbol. */
export function collectRefs(
  p: Program,
  isReg: (sym: string) => boolean,
  rawSymsOf: (l: Extract<PLine, { kind: 'raw' }>) => string[],
): Map<string, Ref[]> {
  const refs = new Map<string, Ref[]>();
  const add = (sym: string, r: Ref) => {
    if (!isReg(sym)) return;
    const list = refs.get(sym);
    if (list) list.push(r);
    else refs.set(sym, [r]);
  };
  p.lines.forEach((l, pos) => {
    if (l.kind === 'op') {
      l.args.forEach((a, i) => {
        if ('sym' in a) add(a.sym, { pos, write: isWrite(l.op, i), inst: l.inst, raw: false });
      });
    } else if (l.kind === 'raw') {
      for (const s of rawSymsOf(l)) add(s, { pos, write: false, inst: l.inst, raw: true });
    }
  });
  return refs;
}

/** Instances containing a jump or Raw ASM. */
export function opaqueInstances(p: Program): Set<number> {
  const s = new Set<number>();
  for (const l of p.lines) {
    if (l.kind === 'raw' || (l.kind === 'op' && JUMP_OPS.has(l.op))) s.add(l.inst);
  }
  return s;
}

export function intervalOf(
  u: Unit,
  refs: ReadonlyMap<string, Ref[]>,
  p: Program,
  opaque: ReadonlySet<number>,
): [number, number] {
  if (u.persistent) return [-1, INF];
  let lo = INF;
  let hi = -1;
  for (const s of u.syms) {
    for (const r of refs.get(s) ?? []) {
      let a = r.pos;
      let b = r.pos;
      if (opaque.has(r.inst)) [a, b] = p.ranges[r.inst] as [number, number];
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
    }
  }
  return [lo, hi];
}

export interface AllocResult {
  reg: Map<string, number>;
  failed: string[];
}

/**
 * First-fit, lowest index. Pinned units first, then persistent units in declaration order, then the rest by
 * interval start (ties: declaration order). Greedy by start is optimal for interval conflicts.
 */
export function allocate(
  units: readonly Unit[],
  interval: ReadonlyMap<string, [number, number]>,
  regs: readonly number[],
): AllocResult {
  const busy = new Map<number, Array<[number, number]>>(regs.map((r) => [r, []]));
  const reg = new Map<string, number>();
  const failed: string[] = [];
  const fits = (r: number, iv: [number, number]) =>
    (busy.get(r) ?? []).every(([a, b]) => iv[1] < a || b < iv[0]);
  const take = (u: Unit, r: number) => {
    reg.set(u.id, r);
    busy.get(r)?.push(interval.get(u.id) as [number, number]);
  };
  const pinned = units.filter((u) => u.pin !== undefined);
  const rest = units.filter((u) => u.pin === undefined);
  for (const u of pinned) {
    const iv = interval.get(u.id) as [number, number];
    if (busy.has(u.pin as number) && fits(u.pin as number, iv)) take(u, u.pin as number);
    else failed.push(u.id);
  }
  const persistent = rest.filter((u) => u.persistent).sort((a, b) => a.order - b.order);
  const transient = rest
    .filter((u) => !u.persistent)
    .sort((a, b) => {
      const ia = interval.get(a.id) as [number, number];
      const ib = interval.get(b.id) as [number, number];
      return ia[0] - ib[0] || a.order - b.order;
    });
  for (const u of [...persistent, ...transient]) {
    const iv = interval.get(u.id) as [number, number];
    const r = regs.find((x) => fits(x, iv));
    if (r === undefined) failed.push(u.id);
    else take(u, r);
  }
  return { reg, failed };
}

/** Largest number of units live at one position, and where. */
export function peakPressure(
  units: readonly Unit[],
  interval: ReadonlyMap<string, [number, number]>,
  lineCount: number,
): { count: number; pos: number } {
  let best = { count: 0, pos: 0 };
  for (let pos = 0; pos < lineCount; pos++) {
    let n = 0;
    for (const u of units) {
      const [a, b] = interval.get(u.id) as [number, number];
      if (a <= pos && pos <= b) n++;
    }
    if (n > best.count) best = { count: n, pos };
  }
  return best;
}

export interface SpillPlan {
  /** unit id -> MREG slot symbol. */
  slot: Map<string, string>;
}

/**
 * Rewrite the program so spilled units live in MREGs. Returns the new program and the declarations of the
 * temporaries (core registers, lifetime `sample`) and slots (MREGs, persistent) it created.
 */
export function applySpills(
  p: Program,
  spilled: readonly Unit[],
  refs: ReadonlyMap<string, Ref[]>,
  nextOrder: () => number,
): { program: Program; decls: Decl[]; slotOf: Map<string, string>; cost: Map<string, number> } {
  const decls: Decl[] = [];
  const slotOf = new Map<string, string>();
  const cost = new Map<string, number>();
  if (spilled.length === 0) return { program: p, decls, slotOf, cost };
  const unitOfSym = new Map<string, Unit>();
  for (const u of spilled) for (const s of u.syms) unitOfSym.set(s, u);
  for (const u of spilled) {
    const slot = `${u.id}@mreg`;
    slotOf.set(u.id, slot);
    decls.push({
      sym: slot,
      req: { sym: slot, cls: 'mreg', lifetime: 'persistent' },
      inst: -1,
      order: nextOrder(),
    });
  }
  // Per (unit, instance): need a load? index of the last write?
  interface Use {
    load: boolean;
    firstPos: number;
    lastWrite: number;
    temp: string;
  }
  const uses = new Map<string, Use>();
  for (const u of spilled) {
    const byInst = new Map<number, Ref[]>();
    for (const s of u.syms) {
      for (const r of refs.get(s) ?? []) {
        const list = byInst.get(r.inst);
        if (list) list.push(r);
        else byInst.set(r.inst, [r]);
      }
    }
    for (const [inst, rs] of [...byInst].sort((a, b) => a[0] - b[0])) {
      const firstPos = Math.min(...rs.map((r) => r.pos));
      const writes = rs.filter((r) => r.write).map((r) => r.pos);
      const firstWrite = writes.length ? Math.min(...writes) : INF;
      // A read at or before the first write needs the stored value (an instruction reads before it writes).
      const load = rs.some((r) => !r.write && r.pos <= firstWrite);
      const lastWrite = writes.length ? Math.max(...writes) : -1;
      const temp = `${u.id}@tmp${inst}`;
      uses.set(`${u.id}\u0000${inst}`, { load, firstPos, lastWrite, temp });
      decls.push({
        sym: temp,
        req: { sym: temp, cls: 'coreReg', lifetime: 'sample' },
        inst,
        order: nextOrder(),
      });
      cost.set(u.id, (cost.get(u.id) ?? 0) + (load ? 1 : 0) + (lastWrite >= 0 ? 1 : 0));
    }
  }
  const lines: PLine[] = [];
  const ranges: Array<[number, number]> = p.ranges.map(() => [0, -1]);
  let currentInst = -1;
  const startInst = (i: number) => {
    if (i === currentInst) return;
    currentInst = i;
    (ranges[i] as [number, number])[0] = lines.length;
  };
  p.lines.forEach((l, pos) => {
    startInst(l.inst);
    const here =
      l.kind === 'op'
        ? [
            ...new Set(
              l.args.flatMap((a) =>
                'sym' in a && unitOfSym.has(a.sym) ? [unitOfSym.get(a.sym) as Unit] : [],
              ),
            ),
          ]
        : [];
    for (const u of here) {
      const use = uses.get(`${u.id}\u0000${l.inst}`) as Use;
      if (use.load && use.firstPos === pos) {
        lines.push({
          kind: 'op',
          inst: l.inst,
          op: 'cpy_cm',
          args: [{ sym: use.temp }, { sym: slotOf.get(u.id) as string }],
          synthetic: `reload ${u.syms.join(', ')} from memory`,
        });
      }
    }
    if (l.kind === 'op' && here.length) {
      lines.push({
        ...l,
        args: l.args.map((a) =>
          'sym' in a && unitOfSym.has(a.sym)
            ? { sym: (uses.get(`${(unitOfSym.get(a.sym) as Unit).id}\u0000${l.inst}`) as Use).temp }
            : a,
        ),
      });
    } else lines.push(l);
    for (const u of here) {
      const use = uses.get(`${u.id}\u0000${l.inst}`) as Use;
      if (use.lastWrite === pos) {
        lines.push({
          kind: 'op',
          inst: l.inst,
          op: 'cpy_mc',
          args: [{ sym: slotOf.get(u.id) as string }, { sym: use.temp }],
          synthetic: `store ${u.syms.join(', ')} to memory`,
        });
      }
    }
    (ranges[l.inst] as [number, number])[1] = lines.length - 1;
  });
  return { program: { lines, ranges }, decls, slotOf, cost };
}
