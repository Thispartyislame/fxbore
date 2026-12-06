/**
 * FAKE lower()+compile() pipeline for UI development. Produces a plausible `AsmProgram` with `origin`s
 * and a `ResourceReport`. The instructions are PLACEHOLDER pseudo-ops (`fake.*`), never real FXCore
 * mnemonics, and the limits are placeholders until A1 publishes `FXCORE_LIMITS`.
 */
import type {
  AsmLine,
  AsmProgram,
  BlockDef,
  BlockType,
  CodegenContext,
  Diagnostic,
  NodeId,
  Operand,
  PatchGraph,
  ResourceKind,
  ResourceReport,
} from '@fxstudio/contracts';
import { FAKE_LIMITS } from './chip.ts';

export interface CompileResult {
  asm: AsmProgram;
  report: ResourceReport;
  diagnostics: Diagnostic[];
}

/** Placeholder budget derived from the fake ChipLimits. The real values come from A1. */
export function fakeAvailable(sampleRate: number): Record<ResourceKind, number> {
  return {
    instructions: FAKE_LIMITS.instructions.value,
    insclks: FAKE_LIMITS.insclksPerSample(sampleRate).value,
    coreRegs: FAKE_LIMITS.coreRegisters.value,
    mregs: FAKE_LIMITS.mregs.value,
    delayWords: FAKE_LIMITS.delayMemoryWords.value,
    sineLfos: FAKE_LIMITS.sineLfos.value,
    rampLfos: FAKE_LIMITS.rampLfos.value,
  };
}

/** Fake per-instruction clock cost (real costs come from the instruction-set document). */
const FAKE_INSCLKS_PER_OP = 1;

const emptyUsage = (): Record<ResourceKind, number> => ({
  instructions: 0,
  insclks: 0,
  coreRegs: 0,
  mregs: 0,
  delayWords: 0,
  sineLfos: 0,
  rampLfos: 0,
});

/** Kahn's algorithm, ties broken by NodeId string compare (ADR-005). */
export function topoOrder(g: PatchGraph): NodeId[] {
  const indeg = new Map<NodeId, number>(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) indeg.set(e.to.node, (indeg.get(e.to.node) ?? 0) + 1);
  const ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id);
  const out: NodeId[] = [];
  while (ready.length) {
    ready.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const id = ready.shift()!;
    out.push(id);
    for (const e of g.edges) {
      if (e.from.node !== id) continue;
      const d = (indeg.get(e.to.node) ?? 0) - 1;
      indeg.set(e.to.node, d);
      if (d === 0) ready.push(e.to.node);
    }
  }
  return out;
}

function fmt(op: Operand): string {
  if ('sym' in op) return op.sym.replace('::', '.');
  if ('phys' in op) return op.phys;
  if ('imm' in op) return String(Math.round(op.imm * 1000) / 1000);
  return op.label;
}

export function fakeCompile(g: PatchGraph, defs: ReadonlyMap<BlockType, BlockDef>): CompileResult {
  const lines: AsmLine[] = [
    { text: `; ${g.globals.programName || 'Untitled'}` },
    { text: '; PLACEHOLDER pseudo-code from the UI fake compiler, not real FXCore instructions.' },
  ];
  const used = emptyUsage();
  const byNode: ResourceReport['byNode'] = {};
  const diagnostics: Diagnostic[] = [];

  for (const id of topoOrder(g)) {
    const node = g.nodes.find((n) => n.id === id)!;
    const def = defs.get(node.type);
    if (!def) {
      diagnostics.push({
        severity: 'error',
        code: 'BLOCK_UNKNOWN',
        message: `The block "${node.type}" is missing from this version of the app.`,
        nodeId: id,
      });
      continue;
    }
    const origin = { nodeId: id, blockType: node.type };
    const nodeUse: Partial<Record<ResourceKind, number>> = {};
    const bump = (k: ResourceKind, n = 1) => {
      nodeUse[k] = (nodeUse[k] ?? 0) + n;
      used[k] += n;
    };
    const edgeInto = (port: string) => g.edges.find((e) => e.to.node === id && e.to.port === port);
    const ctx: CodegenContext = {
      input(port) {
        const e = edgeInto(port);
        return e ? { sym: `${e.from.node}::${e.from.port}` } : { imm: 0 };
      },
      output(port) {
        if (node.type === 'io.output') return { phys: `out_${port}` };
        return { sym: `${id}::${port}` };
      },
      param(pid) {
        const b = node.params[pid];
        if (b && b.kind !== 'const') return { sym: `${id}::${pid}` };
        const v = b?.kind === 'const' ? b.value : def.params.find((p) => p.id === pid)?.default;
        return { imm: typeof v === 'number' ? v : 0 };
      },
      paramValue(pid) {
        const b = node.params[pid];
        return b?.kind === 'const' ? b.value : def.params.find((p) => p.id === pid)?.default;
      },
      alloc(local, req) {
        if (req.cls === 'coreReg') bump('coreRegs');
        if (req.cls === 'mreg') bump('mregs');
        if (req.cls === 'delay') bump('delayWords', req.size ?? 0);
        return { sym: `${id}::${local}` };
      },
      emit(op, ...args) {
        bump('instructions');
        bump('insclks', FAKE_INSCLKS_PER_OP);
        lines.push({ text: `    ${op.padEnd(12)}${args.map(fmt).join(', ')}`, origin });
      },
      comment(text) {
        lines.push({ text: `    ; ${text}`, origin });
      },
      raw(text) {
        lines.push({ text, origin });
      },
      sampleRate: g.globals.sampleRate,
    };
    lines.push({ text: `; --- ${node.label ?? def.title} (${id})`, origin });
    def.codegen(ctx);
    byNode[id] = nodeUse;
  }

  const available = fakeAvailable(g.globals.sampleRate);
  for (const k of Object.keys(used) as ResourceKind[]) {
    if (used[k] > available[k]) {
      diagnostics.push({
        severity: 'error',
        code: 'RES_OVERFLOW',
        message: `Your patch needs more ${k} than the chip has.`,
      });
    }
  }

  return {
    asm: { name: g.globals.programName, lines },
    report: { used, available, byNode },
    diagnostics,
  };
}
