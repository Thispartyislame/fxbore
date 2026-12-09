/**
 * IR -> FXCore assembly (CONTRACTS.md `compile`): resource allocation, sub-symbol rendering (ADR-013),
 * header presets, immediate conversion, and a resource report.
 *
 * The output text is valid `.fxc` source for the official FXCoreCmdAsm 2026.1 (checked locally in
 * test/compile-official.test.ts, ADR-012) and is assembled once more by our own assembler here, so any
 * remaining problem comes back as a diagnostic on the block that caused it.
 *
 * Facts used (all IS v1.2 unless noted): R0-R15 general registers, ACC32 and FLAGS not allocatable (p.9);
 * 128 MREGs (p.9, DS_V1 p.11); 32768 delay words (p.9, DS_V1 p.12); `.mem NAME SIZE` reserves SIZE+1 words,
 * NAME is the head (p.50); 4 sine LFOs and 2 ramps (DS_V1 p.13); LFOn_S/_C/_F, RAMPn_R/_F SFRs and the
 * LFOn|SIN|COS selector words (pp.40-42); `.creg`/`.mreg`/`.sreg` presets (pp.44-46); operand formats
 * (pp.10-11, conversion rules in asm/operands.ts, probes in test/probes). Instruction clock costs (INSCLKs)
 * are in no document (ADR-008), so the report lists `insclks` in `unknown` and gives 0 for it (ADR-014).
 */
import type {
  AsmLine,
  AsmProgram,
  Diagnostic,
  IR,
  NodeId,
  Operand,
  ResourceKind,
  ResourceReport,
  SourceOrigin,
} from '@fxstudio/contracts';
import { MAXTEMPO_PRESET_SYM } from '@fxstudio/contracts';
import { FXCORE_LIMITS } from './chip/limits.ts';
import { SFR_BY_NAME } from './chip/datasheet.ts';
import { isCoreRegister, isMreg } from './asm/names.ts';
import { convertNumeric, s31Bits } from './asm/operands.ts';
import { parseFxc } from './asm/parser.ts';
import { lookupIsa } from './isa/table.ts';
import type { OperandKind } from './isa/schema.ts';
import { toolchain } from './toolchain.ts';
import {
  allocate,
  applySpills,
  collectRefs,
  INF,
  intervalOf,
  opaqueInstances,
  peakPressure,
  type Ref,
  type Unit,
} from './codegen/allocate.ts';
import { commentText, fractionText, integerText, makeNamer } from './codegen/format.ts';
import {
  buildProgram,
  PARAM0_OPS,
  resolveSym,
  usesR15,
  type Decl,
  type PLine,
  type Program,
  type Resolved,
} from './codegen/program.ts';

export interface CompileResult {
  asm: AsmProgram;
  report: ResourceReport;
  diagnostics: Diagnostic[];
}

export interface CompileOptions {
  /**
   * How delay blocks are written: `mem` (default) declares each with `.mem` and uses its name; `address`
   * writes the numeric head address. Both give identical bytes (verified with the official assembler).
   */
  delayStyle?: 'mem' | 'address';
}

const KINDS: readonly ResourceKind[] = [
  'instructions',
  'insclks',
  'coreRegs',
  'mregs',
  'delayWords',
  'sineLfos',
  'rampLfos',
];

/** Kinds no document lets us compute (ADR-008, ADR-014); their `used`/`byNode` numbers are 0. */
const UNKNOWN_KINDS: readonly ResourceKind[] = ['insclks'];

const zero = (): Record<ResourceKind, number> =>
  Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<ResourceKind, number>;

export function availableResources(sampleRate: number): Record<ResourceKind, number> {
  return {
    instructions: FXCORE_LIMITS.instructions.value,
    insclks: FXCORE_LIMITS.insclksPerSample(sampleRate).value,
    coreRegs: FXCORE_LIMITS.coreRegisters.value,
    mregs: FXCORE_LIMITS.mregs.value,
    delayWords: FXCORE_LIMITS.delayMemoryWords.value,
    sineLfos: FXCORE_LIMITS.sineLfos.value,
    rampLfos: FXCORE_LIMITS.rampLfos.value,
  };
}

const BUG_MESSAGE = (what: string) =>
  `Something went wrong turning ${what} into chip code. This is a bug in the app, not your patch.`;

interface PresetInfo {
  value: number;
  format: string;
  inst: number;
}

/**
 * `IRPreset.sym` for a header preset of MAXTEMPO (SFR 44, settable, 32 bits: IS v1.2 p.41; header SFR word 7:
 * "Communicating with the FXCore" p.4). It is a fixed hardware register, not an allocated symbol, so it is
 * named like a `{ phys }` operand. Format `'int'`, a whole number of samples from 1 to 2^31-1: the official
 * FXCoreCmdAsm 2026.1 aborts on a decimal `.sreg` value above 2^31-1 (test/maxtempo-official.test.ts), and
 * whether the chip compares the count signed or unsigned is UNVERIFIED (no document says).
 */
export { MAXTEMPO_PRESET_SYM };
/** Fixed SFRs that an IR preset may target by name (upper case). */
const FIXED_SFR_PRESETS: ReadonlySet<string> = new Set([MAXTEMPO_PRESET_SYM]);

export function compile(ir: IR, opts: CompileOptions = {}): CompileResult {
  const diagnostics: Diagnostic[] = [];
  const available = availableResources(ir.sampleRate);
  if (ir.irVersion !== 1) {
    diagnostics.push({
      severity: 'error',
      code: 'COMPILE_IR_VERSION',
      message: 'This patch was made by a newer version of the app and cannot be turned into chip code here.',
      detail: `IR version ${String(ir.irVersion)} is not supported (expected 1).`,
    });
    return {
      asm: { name: ir.name, lines: [] },
      report: { used: zero(), available, byNode: {}, unknown: [...UNKNOWN_KINDS] },
      diagnostics,
    };
  }
  const instances = ir.instances;
  const nodeOf = (inst: number): NodeId | undefined => instances[inst]?.nodeId;
  const titleOf = (inst: number): string => {
    const i = instances[inst];
    if (!i) return 'this patch';
    return i.title ? `the "${i.title}" block (${i.nodeId})` : `the ${i.blockType} block (${i.nodeId})`;
  };
  const bug = (inst: number, code: string, detail: string) => {
    const d: Diagnostic = { severity: 'error', code, message: BUG_MESSAGE(titleOf(inst)), detail };
    const n = nodeOf(inst);
    if (n !== undefined) d.nodeId = n;
    diagnostics.push(d);
  };

  // 1. Declarations.
  let orderCounter = 0;
  const nextOrder = () => orderCounter++;
  const decls = new Map<string, Decl>();
  instances.forEach((inst, i) => {
    for (const r of inst.resources) {
      if (decls.has(r.sym)) {
        bug(i, 'COMPILE_DUPLICATE_SYMBOL', `Resource ${r.sym} is declared twice.`);
        continue;
      }
      if (r.cls === 'delay' && !(Number.isInteger(r.size) && (r.size as number) >= 1)) {
        bug(
          i,
          'COMPILE_DELAY_SIZE',
          `Delay ${r.sym} needs a whole-number size of at least 1, got ${String(r.size)}.`,
        );
        continue;
      }
      decls.set(r.sym, { sym: r.sym, req: r, inst: i, order: nextOrder() });
    }
  });

  // 2. Program lines and operand checks.
  const base = buildProgram(ir);
  const badSyms = new Set<string>();
  const checkSym = (inst: number, sym: string, where: string): Resolved | undefined => {
    const r = resolveSym(decls, sym);
    if (!r) {
      if (!badSyms.has(sym))
        bug(inst, 'COMPILE_UNKNOWN_SYMBOL', `${where} uses ${sym}, which no block declared.`);
      badSyms.add(sym);
    }
    return r;
  };
  for (const l of base.lines) {
    if (l.kind === 'raw') {
      for (const s of l.syms) checkSym(l.inst, s, 'A Raw ASM line');
      continue;
    }
    if (l.kind !== 'op') continue;
    const e = lookupIsa(l.op);
    if (!e) {
      bug(l.inst, 'COMPILE_UNKNOWN_OP', `"${l.op}" is not an FXCore instruction (IS v1.2 pp.13-38).`);
      continue;
    }
    if (e.operands.length !== l.args.length) {
      bug(
        l.inst,
        'COMPILE_OPERAND_COUNT',
        `${l.op.toUpperCase()} takes ${e.operands.length} operand(s) (${e.source}), got ${l.args.length}.`,
      );
      continue;
    }
    l.args.forEach((a, i) => {
      if (!('sym' in a)) return;
      const r = checkSym(l.inst, a.sym, l.op.toUpperCase());
      if (r && !symFits(e.operands[i] as OperandKind, r)) {
        bug(
          l.inst,
          'COMPILE_OPERAND_CLASS',
          `${l.op.toUpperCase()} operand ${i + 1} is ${e.operands[i]}, but ${a.sym} is a ${r.cls}${'part' in r ? ` (${r.part})` : ''}.`,
        );
      }
    });
  }

  // 3. Presets by symbol (first one wins; repeats are reported).
  const presetOf = new Map<string, PresetInfo>();
  const fixedSfrPresets = new Map<string, PresetInfo>();
  for (const p of ir.presets) {
    const fixed = p.sym.toUpperCase();
    if (!p.sym.includes('::') && FIXED_SFR_PRESETS.has(fixed)) {
      const prev = fixedSfrPresets.get(fixed);
      if (prev) {
        if (prev.value !== p.value || prev.format !== p.format)
          bug(
            -1,
            'PRESET_DUPLICATE',
            `${fixed}: two different starting values (${prev.value} and ${p.value}).`,
          );
        continue;
      }
      fixedSfrPresets.set(fixed, { value: p.value, format: p.format, inst: -1 });
      continue;
    }
    const r = resolveSym(decls, p.sym);
    const inst = r ? (decls.get(r.sym)?.inst ?? -1) : -1;
    if (!r) {
      bug(inst, 'COMPILE_UNKNOWN_SYMBOL', `A header preset targets ${p.sym}, which no block declared.`);
      continue;
    }
    const prev = presetOf.get(p.sym);
    if (prev) {
      const same = prev.value === p.value && prev.format === p.format;
      const d: Diagnostic = {
        severity: same ? 'warning' : 'error',
        code: 'PRESET_DUPLICATE',
        message: same
          ? `${titleOf(inst)} sets the same starting value twice. The extra one is ignored.`
          : `${titleOf(inst)} asks for two different starting values for the same thing. Only one can be used.`,
        detail: `Two IR presets for ${p.sym}: ${prev.value} (${prev.format}) and ${p.value} (${p.format}). The official assembler rejects a second preset for one register (probes e20-e22).`,
      };
      const n = nodeOf(inst);
      if (n !== undefined) d.nodeId = n;
      diagnostics.push(d);
      continue;
    }
    presetOf.set(p.sym, { value: p.value, format: p.format, inst });
  }

  // 4. Core-register units.
  const r15Reason = usesR15(base);
  const regPool = Array.from({ length: r15Reason ? 15 : 16 }, (_, i) => i);
  const isCore = (s: string) => decls.get(s)?.req.cls === 'coreReg';
  const rawSymsOf = (l: Extract<PLine, { kind: 'raw' }>) => l.syms;
  const refs0 = collectRefs(base, isCore, rawSymsOf);
  const coreDecls = [...decls.values()].filter((d) => d.req.cls === 'coreReg' && refs0.has(d.sym));
  const units: Unit[] = [];
  const unitOf = new Map<string, Unit>();
  const constGroups = new Map<string, Unit>();
  for (const d of coreDecls) {
    const rs = refs0.get(d.sym) as Ref[];
    const firstPos = Math.min(...rs.map((r) => r.pos));
    const readsFirst = rs.some((r) => r.pos === firstPos && !r.write && !r.raw);
    const preset = presetOf.get(d.sym);
    const persistent = d.req.lifetime === 'persistent' || preset !== undefined || readsFirst;
    let pin: number | undefined;
    if (d.req.pin !== undefined) {
      const p = d.req.pin.toLowerCase();
      if (isCoreRegister(p) && regPool.includes(Number(p.slice(1)))) pin = Number(p.slice(1));
      else
        pinWarning(
          d,
          `${d.req.pin} is not a core register this program can use${r15Reason ? ` (R15 is needed by ${r15Reason})` : ''}`,
        );
    }
    // Values that are never written and start from the same preset are the same constant: share a register.
    const neverWritten = rs.every((r) => !r.write && !r.raw);
    if (persistent && neverWritten && pin === undefined) {
      const key = preset ? `${preset.format}\u0000${preset.value}` : 'none';
      const g = constGroups.get(key);
      if (g) {
        g.syms.push(d.sym);
        for (const r of rs) if (!g.insts.includes(r.inst)) g.insts.push(r.inst);
        unitOf.set(d.sym, g);
        continue;
      }
    }
    const u: Unit = {
      id: d.sym,
      syms: [d.sym],
      persistent,
      order: d.order,
      insts: [...new Set(rs.map((r) => r.inst))],
    };
    if (pin !== undefined) u.pin = pin;
    if (persistent && neverWritten && pin === undefined) {
      constGroups.set(preset ? `${preset.format}\u0000${preset.value}` : 'none', u);
    }
    units.push(u);
    unitOf.set(d.sym, u);
  }

  function pinWarning(d: Decl, why: string) {
    const w: Diagnostic = {
      severity: 'warning',
      code: 'PIN_IGNORED',
      message: `A manual resource choice in ${titleOf(d.inst)} can't be used, so the app picks one automatically.`,
      detail: `Pin for ${d.sym} ignored: ${why}.`,
    };
    const n = nodeOf(d.inst);
    if (n !== undefined) w.nodeId = n;
    diagnostics.push(w);
  }

  // 5. Allocate core registers; spill persistent units to MREGs while it does not fit.
  const opaque0 = opaqueInstances(base);
  const candidates = units
    .filter((u) => u.persistent && u.pin === undefined && u.insts.every((i) => !opaque0.has(i)))
    .filter((u) => u.syms.every((s) => (refs0.get(s) ?? []).every((r) => !r.raw)))
    .map((u) => ({ u, cost: spillCost(u, refs0) }))
    .sort((a, b) => a.cost - b.cost || a.u.order - b.u.order)
    .map((x) => x.u);
  let spilled: Unit[] = [];
  let program: Program = base;
  let extraDecls: Decl[] = [];
  let slotOf = new Map<string, string>();
  let regOf = new Map<string, number>();
  let failed: string[] = [];
  let allUnits: Unit[] = units;
  let intervals = new Map<string, [number, number]>();
  const savedOrder = orderCounter;
  for (let k = 0; ; k++) {
    orderCounter = savedOrder;
    const sp = applySpills(base, spilled, refs0, nextOrder);
    program = sp.program;
    extraDecls = sp.decls;
    slotOf = sp.slotOf;
    const spilledIds = new Set(spilled.map((u) => u.id));
    const tempUnits: Unit[] = sp.decls
      .filter((d) => d.req.cls === 'coreReg')
      .map((d) => ({ id: d.sym, syms: [d.sym], persistent: false, order: d.order, insts: [d.inst] }));
    allUnits = [...units.filter((u) => !spilledIds.has(u.id)), ...tempUnits];
    const tempSet = new Set(tempUnits.map((u) => u.id));
    const refs = collectRefs(
      program,
      (s) => (isCore(s) && !spilled.some((u) => u.syms.includes(s))) || tempSet.has(s),
      rawSymsOf,
    );
    const opaque = opaqueInstances(program);
    intervals = new Map(allUnits.map((u) => [u.id, intervalOf(u, refs, program, opaque)]));
    const res = allocate(allUnits, intervals, regPool);
    regOf = res.reg;
    failed = res.failed;
    if (failed.length === 0 || k >= candidates.length) break;
    spilled = candidates.slice(0, k + 1);
  }
  if (spilled.length && failed.length === 0) {
    diagnostics.push({
      severity: 'info',
      code: 'RES_CORE_REGS_SPILLED',
      message: `This patch holds more numbers than the chip's fast scratch slots, so ${spilled.length} of them are kept in memory slots instead. It still works; it just uses a few more steps.`,
      detail: `${spilled.length} persistent value(s) moved to MREGs (CPY_CM before use, CPY_MC after the last write; IS v1.2 p.23): ${spilled.map((u) => u.syms.join('+')).join(', ')}.`,
    });
  }
  if (failed.length) {
    const peak = peakPressure(allUnits, intervals, program.lines.length);
    const at = program.lines[peak.pos];
    const where = at ? titleOf(at.inst) : 'the program';
    const d: Diagnostic = {
      severity: 'error',
      code: 'RES_CORE_REGS_FULL',
      message: `You've run out of scratch slots: at ${where} the patch needs to hold ${peak.count} numbers at once, but the chip only has ${regPool.length} fast slots. Remove a block or split long chains of blocks that all run in parallel.`,
      detail:
        `Core registers: ${peak.count} live values at line ${peak.pos} vs ${regPool.length} allocatable (R0-R${regPool.length - 1}` +
        `${r15Reason ? `; R15 is PARAM0 for ${r15Reason}, IS v1.2 pp.35-37` : ''}). ` +
        `${spilled.length} persistent value(s) already moved to MREGs; the rest are values passed between blocks within one sample, which cannot be spilled without extra temporaries. Unassigned: ${failed.join(', ')}.`,
    };
    const n = at ? nodeOf(at.inst) : undefined;
    if (n !== undefined) d.nodeId = n;
    diagnostics.push(d);
  }

  // 6. MREGs: requested ones (exclusive; any of them may be read indirectly by CPY_CMX), then spill slots.
  const mregOf = new Map<string, number>();
  {
    const refsM = collectRefs(program, (s) => decls.get(s)?.req.cls === 'mreg', rawSymsOf);
    const wanted = [...decls.values()].filter((d) => d.req.cls === 'mreg' && refsM.has(d.sym));
    const used = new Set<number>();
    const over: string[] = [];
    for (const d of wanted) {
      if (d.req.pin === undefined) continue;
      const p = d.req.pin.toLowerCase();
      const n = Number(p.slice(2));
      if (isMreg(p) && !used.has(n)) {
        used.add(n);
        mregOf.set(d.sym, n);
      } else pinWarning(d, `${d.req.pin} is not a free memory register`);
    }
    const slots = [...slotOf.values()];
    for (const sym of [...wanted.filter((d) => !mregOf.has(d.sym)).map((d) => d.sym), ...slots]) {
      let n = 0;
      while (used.has(n)) n++;
      if (n >= FXCORE_LIMITS.mregs.value) {
        over.push(sym);
        continue;
      }
      used.add(n);
      mregOf.set(sym, n);
    }
    if (over.length) {
      const first = decls.get(over[0] as string) ?? extraDecls.find((d) => d.sym === over[0]);
      const d: Diagnostic = {
        severity: 'error',
        code: 'RES_MREGS_FULL',
        message: `You've run out of memory slots: the patch needs ${wanted.length + slots.length}, and the chip has ${FXCORE_LIMITS.mregs.value}. Remove some blocks.`,
        detail: `MREGs requested: ${wanted.length}, spill slots: ${slots.length}; MR0-MR${FXCORE_LIMITS.mregs.value - 1} available (IS v1.2 p.9). Unassigned: ${over.join(', ')}.`,
      };
      const n = first ? nodeOf(first.inst) : undefined;
      if (n !== undefined) d.nodeId = n;
      diagnostics.push(d);
    }
  }

  // 7. LFOs, ramps and delay memory: persistent, first fit in declaration order.
  const referenced = new Set<string>();
  for (const l of program.lines) {
    const syms =
      l.kind === 'op' ? l.args.flatMap((a) => ('sym' in a ? [a.sym] : [])) : l.kind === 'raw' ? l.syms : [];
    for (const s of syms) {
      const r = resolveSym(decls, s);
      if (r) referenced.add(r.sym);
    }
  }
  for (const p of presetOf.keys()) {
    const r = resolveSym(decls, p);
    if (r && (r.cls === 'sineLfo' || r.cls === 'rampLfo')) referenced.add(r.sym);
  }
  const lfoOf = assignFixed('sineLfo', FXCORE_LIMITS.sineLfos.value, /^lfo([0-3])$/);
  const rampOf = assignFixed('rampLfo', FXCORE_LIMITS.rampLfos.value, /^(?:ramp|rmp)([01])$/);

  function assignFixed(cls: 'sineLfo' | 'rampLfo', count: number, pinRe: RegExp): Map<string, number> {
    const out = new Map<string, number>();
    const want = [...decls.values()].filter((d) => d.req.cls === cls && referenced.has(d.sym));
    const used = new Set<number>();
    for (const d of want) {
      if (d.req.pin === undefined) continue;
      const m = pinRe.exec(d.req.pin.toLowerCase());
      const n = m ? Number(m[1]) : -1;
      if (n >= 0 && !used.has(n)) {
        used.add(n);
        out.set(d.sym, n);
      } else
        pinWarning(
          d,
          `${d.req.pin} is not a free ${cls === 'sineLfo' ? 'LFO (LFO0-LFO3)' : 'ramp (RAMP0-RAMP1)'}`,
        );
    }
    const over: Decl[] = [];
    for (const d of want) {
      if (out.has(d.sym)) continue;
      let n = 0;
      while (used.has(n)) n++;
      if (n >= count) {
        over.push(d);
        continue;
      }
      used.add(n);
      out.set(d.sym, n);
    }
    if (over.length) {
      const names = over.map((d) => titleOf(d.inst));
      const d: Diagnostic = {
        severity: 'error',
        code: cls === 'sineLfo' ? 'RES_SINE_LFOS_FULL' : 'RES_RAMP_LFOS_FULL',
        message:
          cls === 'sineLfo'
            ? `You've run out of wobble generators (LFOs): the chip has ${count}, and this patch needs ${want.length}. Remove a modulation effect or a wobble-controlled knob. Not assigned: ${names.join(', ')}.`
            : `You've run out of ramp generators: the chip has ${count}, and this patch needs ${want.length}. Remove a pitch effect. Not assigned: ${names.join(', ')}.`,
        detail: `${cls}: ${want.length} requested, ${count} on the chip (DS_V1 p.13). Unassigned: ${over.map((x) => x.sym).join(', ')}.`,
      };
      const n = nodeOf((over[0] as Decl).inst);
      if (n !== undefined) d.nodeId = n;
      diagnostics.push(d);
    }
    return out;
  }

  const namer = makeNamer();
  const delays: Array<{ d: Decl; base: number; size: number; name: string }> = [];
  {
    let next = 0;
    for (const d of decls.values()) {
      if (d.req.cls !== 'delay' || !referenced.has(d.sym)) continue;
      if (d.req.pin !== undefined) pinWarning(d, 'delay blocks are always placed automatically');
      const size = d.req.size as number;
      const local = d.sym.slice(d.sym.indexOf('::') + 2);
      delays.push({ d, base: next, size, name: namer('d', instances[d.inst]?.nodeId ?? '', local) });
      next += size;
    }
    const total = next;
    const limit = FXCORE_LIMITS.delayMemoryWords.value;
    if (total > limit) {
      const parts = delays
        .map((x) => `${titleOf(x.d.inst)} uses ${Math.round((100 * x.size) / limit)}%`)
        .join('; ');
      const biggest = [...delays].sort((a, b) => b.size - a.size || a.base - b.base)[0];
      const d: Diagnostic = {
        severity: 'error',
        code: 'RES_DELAY_FULL',
        message: `You've run out of echo memory: this patch needs ${total} slots but the chip has ${limit} (about ${Math.round((limit / ir.sampleRate) * 1000)} ms of sound in total). ${parts}. Make a delay shorter or remove one.`,
        detail: `Delay words: ${total} requested vs ${limit} (IS v1.2 p.9, DS_V1 p.12). Blocks: ${delays.map((x) => `${x.d.sym}=${x.size}`).join(', ')}.`,
      };
      const n = biggest ? nodeOf(biggest.d.inst) : undefined;
      if (n !== undefined) d.nodeId = n;
      diagnostics.push(d);
    }
  }
  const delayOf = new Map(delays.map((x) => [x.d.sym, x]));

  // 8. Render.
  const lines: AsmLine[] = [];
  const push = (text: string, inst?: number) => {
    const line: AsmLine = { text };
    const i = inst === undefined ? undefined : instances[inst];
    if (i) line.origin = { nodeId: i.nodeId, blockType: i.blockType } satisfies SourceOrigin;
    lines.push(line);
  };
  const symName = (sym: string) => commentText(sym).replace(/\s+/g, '_');
  const coreText = (sym: string): string => {
    const u = unitOf.get(sym);
    const r = regOf.get(u && !slotOf.has(u.id) ? u.id : sym);
    return r === undefined ? `unassigned_${symName(sym).replace(/[^A-Za-z0-9_]/g, '_')}` : `r${r}`;
  };
  const mregText = (sym: string): string => {
    const n = mregOf.get(sym);
    return n === undefined ? `unassigned_${symName(sym).replace(/[^A-Za-z0-9_]/g, '_')}` : `mr${n}`;
  };
  const unassigned = (sym: string) => `unassigned_${symName(sym).replace(/[^A-Za-z0-9_]/g, '_')}`;
  const delayText = (sym: string): string => {
    const x = delayOf.get(sym);
    if (!x) return unassigned(sym);
    return opts.delayStyle === 'address' ? integerText(x.base) : x.name;
  };
  const resolvedText = (r: Resolved, raw: boolean): string => {
    switch (r.cls) {
      case 'coreReg':
        return coreText(r.sym);
      case 'mreg':
        return mregText(r.sym);
      case 'delay':
        return delayText(r.sym);
      case 'sineLfo': {
        const n = lfoOf.get(r.sym);
        if (n === undefined) return unassigned(r.sym);
        if (r.part === 'sel') return raw ? `lfo${n}` : `lfo${n}|sin`;
        if (r.part === 'cos') return `lfo${n}|cos`;
        return `lfo${n}_${r.part.toLowerCase()}`;
      }
      case 'rampLfo': {
        const n = rampOf.get(r.sym);
        if (n === undefined) return unassigned(r.sym);
        if (r.part === 'sel') return `rmp${n}`;
        return `ramp${n}_${r.part.toLowerCase()}`;
      }
    }
  };
  const allDecls = new Map([...decls, ...extraDecls.map((d) => [d.sym, d] as const)]);
  const symText = (sym: string, raw = false): string => {
    const r = resolveSym(allDecls, sym);
    return r ? resolvedText(r, raw) : unassigned(sym);
  };

  const operandText = (l: Extract<PLine, { kind: 'op' }>, i: number, a: Operand): string => {
    const kind = lookupIsa(l.op)?.operands[i];
    if ('sym' in a) return symText(a.sym);
    if ('phys' in a) return a.phys.toLowerCase();
    if ('label' in a) return a.label;
    return immText(l, i, kind, a.imm, a.format);
  };

  const immText = (
    l: Extract<PLine, { kind: 'op' }>,
    i: number,
    kind: OperandKind | undefined,
    v: number,
    format: string | undefined,
  ): string => {
    const M = l.op.toUpperCase();
    const fail = (code: string, message: string, detail: string) => {
      const d: Diagnostic = { severity: 'error', code, message, detail };
      const n = nodeOf(l.inst);
      if (n !== undefined) d.nodeId = n;
      diagnostics.push(d);
    };
    if (!Number.isFinite(v)) {
      fail('IMM_NOT_A_NUMBER', BUG_MESSAGE(titleOf(l.inst)), `${M} operand ${i + 1} is ${String(v)}.`);
      return '0';
    }
    if (
      kind === undefined ||
      kind === 'creg' ||
      kind === 'cregna' ||
      kind === 'mreg' ||
      kind === 'sfr' ||
      kind === 'offset'
    ) {
      if (kind !== undefined)
        bug(
          l.inst,
          'COMPILE_OPERAND_CLASS',
          `${M} operand ${i + 1} is ${kind}; it cannot take the number ${v}.`,
        );
      return integerText(v);
    }
    const fraction = kind === 's15' || kind === 's7';
    if (format !== undefined) {
      const fmtFraction = /^S\d*\.\d+$/i.test(format);
      if (fmtFraction !== fraction) {
        bug(
          l.inst,
          'IMM_FORMAT_MISMATCH',
          `${M} operand ${i + 1} is ${kind}, but the IR says the value is in format ${format}.`,
        );
      }
    }
    if (!fraction && !Number.isInteger(v)) {
      fail(
        'IMM_NOT_INTEGER',
        `${titleOf(l.inst)} needs a whole number for ${M}, but got ${v}. This is a bug in the app, not your patch.`,
        `${M} operand ${i + 1} is ${kind} (a whole number, ${lookupIsa(l.op)?.source}); the IR gave ${v}. The compiler never rounds silently.`,
      );
      return integerText(Math.trunc(v));
    }
    const c = convertNumeric(kind, v, l.op);
    if (!c.ok) {
      fail(
        'IMM_OUT_OF_RANGE',
        `A setting in ${titleOf(l.inst)} is outside what the chip can do: ${c.message}`,
        c.detail,
      );
    }
    return fraction ? fractionText(v) : integerText(v);
  };

  push(`; ${commentText(ir.name)}`);
  push('; Generated by FXCore Studio from the patch graph. Edit the patch, not this file.');
  push(`; Sample rate: ${ir.sampleRate} Hz`);
  // Register map, for experts reading the code.
  const regLines: string[] = [];
  for (let r = 0; r < 16; r++) {
    const syms = allUnits.filter((u) => regOf.get(u.id) === r).flatMap((u) => u.syms);
    if (syms.length) regLines.push(`;   r${r}: ${commentText(syms.join(', '))}`);
    else if (r === 15 && r15Reason)
      regLines.push(`;   r15: PARAM0 for ${commentText(r15Reason)} (not allocated)`);
  }
  for (const [unitId, slot] of slotOf) {
    const n = mregOf.get(slot);
    if (n !== undefined)
      regLines.push(
        `;   mr${n}: ${commentText((unitOf.get(unitId)?.syms ?? [unitId]).join(', '))} (kept in memory)`,
      );
  }
  for (const [sym, n] of mregOf) if (!sym.endsWith('@mreg')) regLines.push(`;   mr${n}: ${commentText(sym)}`);
  if (regLines.length) {
    push(';');
    push('; Registers:');
    for (const t of regLines) push(t);
  }

  if (delays.length) {
    push('');
    push('; Delay memory (each block holds SIZE+1 words; the name is the write head, IS v1.2 p.50)');
    for (const x of delays) {
      const at = `words ${x.base}-${x.base + x.size - 1}`;
      if (opts.delayStyle === 'address') push(`; ${x.name}: ${at}`, x.d.inst);
      else push(`.mem ${x.name} ${x.size - 1} ; ${at}`, x.d.inst);
    }
  }

  // Header presets.
  const presetLines: Array<{ text: string; inst: number }> = [];
  {
    const byTarget = new Map<string, string>();
    for (const [sym, p] of presetOf) {
      const r = resolveSym(decls, sym) as Resolved;
      const target = presetTarget(sym, r, p.inst);
      if (target === undefined) continue;
      const value = presetValueText(p, sym);
      if (value === undefined) continue;
      const prev = byTarget.get(target.name);
      if (prev !== undefined) {
        if (prev !== value) {
          bug(
            p.inst,
            'PRESET_DUPLICATE',
            `${target.name} would get two starting values (${prev} and ${value}).`,
          );
        }
        continue; // shared constant register: one preset is enough
      }
      byTarget.set(target.name, value);
      presetLines.push({ text: `.${target.dir} ${target.name} ${value}`, inst: p.inst });
    }
  }
  for (const [name, p] of fixedSfrPresets) {
    if (p.format !== 'int' || !Number.isInteger(p.value) || p.value < 1 || p.value > 2 ** 31 - 1) {
      bug(
        -1,
        'PRESET_RANGE',
        `${name}: preset ${p.value} (${p.format}) is not a whole number of samples from 1 to 2147483647.`,
      );
      continue;
    }
    presetLines.push({ text: `.sreg ${name} ${integerText(p.value)}`, inst: p.inst });
  }
  function presetTarget(sym: string, r: Resolved, inst: number): { dir: string; name: string } | undefined {
    switch (r.cls) {
      case 'coreReg': {
        const u = unitOf.get(r.sym);
        if (!u) return undefined; // never used in code: nothing to preset
        const slot = slotOf.get(u.id);
        if (slot !== undefined) return mregOf.has(slot) ? { dir: 'mreg', name: mregText(slot) } : undefined;
        return regOf.has(u.id) ? { dir: 'creg', name: coreText(r.sym) } : undefined;
      }
      case 'mreg':
        return mregOf.has(r.sym) ? { dir: 'mreg', name: mregText(r.sym) } : undefined;
      case 'sineLfo':
      case 'rampLfo': {
        if (r.part !== 'F') {
          bug(
            inst,
            'PRESET_TARGET',
            `${sym}: only the frequency SFR (.F) of an LFO or ramp can be preset (IS v1.2 p.41).`,
          );
          return undefined;
        }
        const name = resolvedText(r, false);
        if (!SFR_BY_NAME.has(name)) return undefined; // unassigned: reported already
        return { dir: 'sreg', name };
      }
      case 'delay':
        bug(inst, 'PRESET_TARGET', `${sym} is a delay block; it has no starting value.`);
        return undefined;
    }
  }
  function presetValueText(p: PresetInfo, sym: string): string | undefined {
    if (p.format === 'S.31') {
      const c = s31Bits(p.value);
      if (!c.ok) {
        const d: Diagnostic = {
          severity: 'error',
          code: 'PRESET_RANGE',
          message: `A starting value in ${titleOf(p.inst)} is too big for the chip: ${c.message}`,
          detail: `${sym}: ${c.detail}`,
        };
        const n = nodeOf(p.inst);
        if (n !== undefined) d.nodeId = n;
        diagnostics.push(d);
        return undefined;
      }
      return fractionText(p.value);
    }
    if (p.format === 'int') {
      if (!Number.isInteger(p.value) || p.value < -(2 ** 31) || p.value > 2 ** 32 - 1) {
        bug(p.inst, 'PRESET_RANGE', `${sym}: integer preset ${p.value} is not a 32-bit whole number.`);
        return undefined;
      }
      // The official assembler stops on a decimal preset above 2^31-1 but takes the same bits in hex.
      return p.value > 2 ** 31 - 1 ? `0x${p.value.toString(16).toUpperCase()}` : integerText(p.value);
    }
    bug(
      p.inst,
      'PRESET_FORMAT',
      `${sym}: preset format "${p.format}" is not supported (use "S.31" or "int").`,
    );
    return undefined;
  }
  if (presetLines.length) {
    push('');
    push('; Starting values, loaded with the program instead of costing instructions (IS v1.2 pp.44-46)');
    for (const p of presetLines) push(p.text, p.inst);
  }

  // Code, instance by instance.
  let inst = -1;
  for (const l of program.lines) {
    if (l.inst !== inst) {
      inst = l.inst;
      const i = instances[inst];
      push('', inst);
      // The block's title for people, its node id for experts (ADR-014), e.g. `; ---- Gain (gain-1) ----`.
      const head = i?.title?.trim() ? i.title : (i?.blockType ?? '');
      push(`; ---- ${commentText(head)} (${commentText(i?.nodeId ?? '')}) ----`, inst);
    }
    if (l.kind === 'comment') push(`; ${commentText(l.text)}`, l.inst);
    else if (l.kind === 'raw')
      push(
        l.text.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_m, local: string) =>
          symText(`${instances[l.inst]?.nodeId}::${local}`, true),
        ),
        l.inst,
      );
    else {
      const ops = l.args.map((a, i) => operandText(l, i, a)).join(', ');
      const note = l.synthetic ?? l.comment;
      push(`${l.op}${ops ? ` ${ops}` : ''}${note ? ` ; ${commentText(note)}` : ''}`, l.inst);
    }
  }
  const asm: AsmProgram = { name: ir.name, lines };

  // 9. Assemble our own output: every problem left is reported on the block that caused it.
  const text = lines.map((l) => l.text).join('\n') + '\n';
  const lineOrigin = (line: number | undefined) => (line === undefined ? undefined : lines[line - 1]?.origin);
  const instrByLine = new Set(
    parseFxc(text)
      .ast.statements.filter((s) => s.kind === 'instruction')
      .map((s) => s.span.line),
  );
  if (!diagnostics.some((d) => d.severity === 'error')) {
    const res = toolchain.assemble(text, { name: ir.name });
    for (const d of res.diagnostics) {
      const o = lineOrigin(d.line);
      const out: Diagnostic = {
        ...d,
        message: o ? `In ${o.blockType} (${o.nodeId}): ${d.message}` : d.message,
      };
      if (o) out.nodeId = o.nodeId;
      diagnostics.push(out);
    }
  }

  // 10. Report.
  const used = zero();
  const byNode: ResourceReport['byNode'] = {};
  const bump = (inst: number, k: ResourceKind, n = 1) => {
    const id = nodeOf(inst);
    if (id === undefined || n === 0) return;
    const rec = (byNode[id] ??= {});
    rec[k] = (rec[k] ?? 0) + n;
  };
  for (const i of instances) byNode[i.nodeId] ??= {};
  used.instructions = instrByLine.size;
  for (const line of instrByLine) {
    const o = lines[line - 1]?.origin;
    const idx = o ? instances.findIndex((x) => x.nodeId === o.nodeId) : -1;
    if (idx >= 0) bump(idx, 'instructions');
  }
  // insclks stays 0 and is listed in `unknown`: no per-instruction clock cost is published (ADR-008, STATUS Q1).
  const physRegs = new Set<number>(regOf.values());
  const r15Users = new Set<number>();
  for (const l of program.lines) {
    if (l.kind !== 'op') continue;
    if (PARAM0_OPS.has(l.op) || l.args.some((a) => 'phys' in a && a.phys.toLowerCase() === 'r15'))
      r15Users.add(l.inst);
  }
  if (r15Users.size) physRegs.add(15);
  used.coreRegs = physRegs.size;
  for (const i of r15Users) bump(i, 'coreRegs');
  for (const u of allUnits) {
    const r = regOf.get(u.id);
    if (r === undefined) continue;
    const owner = decls.get(u.syms[0] as string)?.inst ?? extraDecls.find((d) => d.sym === u.id)?.inst;
    if (owner !== undefined && owner >= 0) bump(owner, 'coreRegs');
  }
  used.mregs = mregOf.size;
  for (const [sym] of mregOf) {
    const unitId = [...slotOf].find(([, s]) => s === sym)?.[0];
    const owner = decls.get(unitId ?? sym)?.inst;
    if (owner !== undefined) bump(owner, 'mregs');
  }
  for (const x of delays) {
    used.delayWords += x.size;
    bump(x.d.inst, 'delayWords', x.size);
  }
  used.sineLfos = lfoOf.size;
  for (const sym of lfoOf.keys()) bump((decls.get(sym) as Decl).inst, 'sineLfos');
  used.rampLfos = rampOf.size;
  for (const sym of rampOf.keys()) bump((decls.get(sym) as Decl).inst, 'rampLfos');

  if (used.instructions > available.instructions) {
    diagnostics.push({
      severity: 'error',
      code: 'RES_INSTRUCTIONS_FULL',
      message: `This patch needs ${used.instructions} steps, but a program can hold at most ${available.instructions}. Remove some blocks.`,
      detail: `Instruction count ${used.instructions} > ${available.instructions} (DS_V1 p.7).`,
    });
  }

  return { asm, report: { used, available, byNode, unknown: [...UNKNOWN_KINDS] }, diagnostics };
}

/** Can a resolved symbol fill an operand of `kind`? */
function symFits(kind: OperandKind, r: Resolved): boolean {
  switch (kind) {
    case 'creg':
    case 'cregna':
      return r.cls === 'coreReg';
    case 'mreg':
      return r.cls === 'mreg';
    case 'sfr':
      return (
        (r.cls === 'sineLfo' && ['S', 'C', 'F'].includes(r.part)) || (r.cls === 'rampLfo' && r.part !== 'sel')
      );
    case 'addr':
      return r.cls === 'delay';
    case 'chrsel':
      return r.cls === 'sineLfo' && (r.part === 'sel' || r.part === 'cos');
    case 'pitchsel':
      return r.cls === 'rampLfo' && r.part === 'sel';
    default:
      return false;
  }
}

/** Extra instructions a spill of `u` would add (a load and/or a store per instance that uses it). */
function spillCost(u: Unit, refs: ReadonlyMap<string, Ref[]>): number {
  const byInst = new Map<number, Ref[]>();
  for (const s of u.syms)
    for (const r of refs.get(s) ?? []) byInst.set(r.inst, [...(byInst.get(r.inst) ?? []), r]);
  let n = 0;
  for (const rs of byInst.values()) {
    const writes = rs.filter((r) => r.write).map((r) => r.pos);
    const firstWrite = writes.length ? Math.min(...writes) : INF;
    if (rs.some((r) => !r.write && r.pos <= firstWrite)) n++;
    if (writes.length) n++;
  }
  return n;
}
