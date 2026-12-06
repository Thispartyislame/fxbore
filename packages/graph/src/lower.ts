import type {
  BlockDef,
  CodegenContext,
  Diagnostic,
  GraphEdge,
  IR,
  IRInstance,
  IRPreset,
  Operand,
  ParamBinding,
  ParamDef,
  PatchGraph,
  PortRef,
  ResourceRequest,
} from '@fxstudio/contracts';
import { cmp, isDelayElement, type BlockDefs } from './defs.ts';
import { paramPort, wireBinding } from './ports.ts';
import { validateGraph } from './validate.ts';

/**
 * Graph -> IR lowering (CONTRACTS.md, ADR-005).
 *
 * Conventions decided here (documented for A1):
 * - Every output port gets a symbol `${nodeId}::out.${port}` (core register, lifetime `wire`: live from the
 *   producer until its last consumer in the same sample, ADR-009).
 * - An unconnected input reads a zero register `${nodeId}::in.${port}.zero`, preset to 0.
 * - `param(id)` for a constant folds to `{ imm }` in engineering units, clamped to the param range.
 *   Params with unit `dB` are handed to codegen as a linear amplitude ratio (10^(dB/20)), both when constant
 *   and when bound, so a block always multiplies by the same kind of number.
 * - `pot` bindings expand into a hidden `control.pot` node with id `${nodeId}#${paramId}` that runs before
 *   its owner. `switch`, `tap` and `lfo` bindings are not supported yet and fall back to the default.
 * - Order: Kahn topological sort, ties broken by NodeId string compare. A feedback loop is cut at the
 *   lowest-id delay element (its input then reads last sample's value).
 */

export const HIDDEN_SEP = '#';
const ZERO_PRESET_FORMAT = 'auto'; // A1 picks the register's native format.

interface WorkNode {
  id: string;
  type: string;
  def: BlockDef;
  /** Effective bindings for every param of `def` (defaults filled in). */
  params: Record<string, ParamBinding>;
  /** For hidden control nodes: the user node + param it feeds. */
  owner?: { nodeId: string; paramId: string };
}

export function outSym(nodeId: string, port: string): string {
  return `${nodeId}::out.${port}`;
}

export function dbToRatio(db: number): number {
  return Math.pow(10, db / 20);
}

function clamp(p: ParamDef, v: number): number {
  let x = v;
  if (p.min !== undefined && x < p.min) x = p.min;
  if (p.max !== undefined && x > p.max) x = p.max;
  return x;
}

function toEngineering(p: ParamDef, v: number): number {
  return p.unit === 'dB' ? dbToRatio(v) : v;
}

export function lower(g: PatchGraph, defs: BlockDefs): { ir: IR; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = validateGraph(g, defs);
  const work = new Map<string, WorkNode>();
  const deps: Array<[string, string]> = [];

  // 1. Collect nodes (sorted for determinism) and expand binding sugar.
  const nodes = [...g.nodes].sort((a, b) => cmp(a.id, b.id));
  for (const node of nodes) {
    const def = defs.get(node.type);
    if (!def || work.has(node.id)) continue; // reported by validateGraph
    const params: Record<string, ParamBinding> = {};
    for (const p of def.params) {
      const b: ParamBinding = node.params[p.id] ?? { kind: 'const', value: p.default };
      const where = { nodeId: node.id, paramId: p.id };
      if (b.kind === 'const' || b.kind === 'wire') {
        params[p.id] = b;
      } else if (b.kind === 'pot') {
        const potDef = defs.get('control.pot');
        if (!potDef) {
          diagnostics.push({
            severity: 'error',
            code: 'BINDING_NO_POT_BLOCK',
            message: `${p.label} is set to follow a knob, but the Pot block is missing from this app.`,
            detail: 'Block type control.pot is not in the block library; cannot expand pot binding.',
            ...where,
          });
          params[p.id] = { kind: 'const', value: p.default };
          continue;
        }
        let taper: string;
        if (typeof b.curve === 'string') taper = b.curve;
        else {
          taper = 'linear';
          diagnostics.push({
            severity: 'warning',
            code: 'BINDING_NOT_SUPPORTED',
            message: `Custom knob curves aren't supported yet, so ${p.label} uses a straight (linear) knob for now.`,
            detail: 'Pot binding with curve.points: custom curves are not lowered yet; using linear.',
            ...where,
          });
        }
        const hid = `${node.id}${HIDDEN_SEP}${p.id}`;
        const lo = toEngineering(p, b.min);
        const hi = toEngineering(p, b.max);
        work.set(hid, {
          id: hid,
          type: potDef.type,
          def: potDef,
          owner: { nodeId: node.id, paramId: p.id },
          params: {
            index: { kind: 'const', value: b.index },
            taper: { kind: 'const', value: taper },
            min: { kind: 'const', value: lo },
            max: { kind: 'const', value: hi },
            smooth: { kind: 'const', value: b.smoothingMs > 0 },
            invert: { kind: 'const', value: b.invert },
          },
        });
        deps.push([hid, node.id]);
        params[p.id] = { kind: 'wire', from: { node: hid, port: 'out' }, ...shapeOf(b) };
      } else {
        diagnostics.push({
          severity: 'warning',
          code: 'BINDING_NOT_SUPPORTED',
          message: `Linking ${p.label} to a ${b.kind === 'lfo' ? 'wobble (LFO)' : b.kind === 'tap' ? 'tap tempo' : 'switch'} isn't supported yet. It stays at its default value for now.`,
          detail: `'${b.kind}' bindings are not lowered yet (planned for M3); using default ${JSON.stringify(p.default)}.`,
          ...where,
        });
        params[p.id] = { kind: 'const', value: p.default };
      }
    }
    work.set(node.id, { id: node.id, type: node.type, def, params });
  }

  // 2. Valid edges only (one per input, endpoints known).
  const incoming = new Map<string, GraphEdge>();
  for (const e of [...g.edges].sort((a, b) => cmp(a.id, b.id))) {
    const f = work.get(e.from.node);
    const t = work.get(e.to.node);
    if (!f || !t || f === t) continue;
    if (!f.def.outputs.some((p) => p.id === e.from.port)) continue;
    const pp = paramPort(t.def, e.to.port);
    if (pp) {
      // ADR-011: an edge stored into a param port (older files) acts like a wire binding.
      if (t.params[pp.id]?.kind === 'const') t.params[pp.id] = wireBinding(e.from, pp, undefined);
      continue;
    }
    if (!t.def.inputs.some((p) => p.id === e.to.port)) continue;
    const key = `${e.to.node}\u0000${e.to.port}`;
    if (incoming.has(key)) continue;
    incoming.set(key, e);
    deps.push([e.from.node, e.to.node]);
  }
  for (const w of [...work.values()].sort((a, b) => cmp(a.id, b.id))) {
    for (const p of w.def.params) {
      const b = w.params[p.id]!;
      if (b.kind === 'wire' && work.has(b.from.node)) {
        deps.push([b.from.node, w.id]);
      }
    }
  }

  // 3. Topological order.
  const order = topoOrder([...work.keys()], deps, (id) => isDelayElement(work.get(id)!.def));

  // 4. Codegen per instance.
  const instances: IRInstance[] = [];
  const presets: IRPreset[] = [];
  for (const id of order) {
    const w = work.get(id)!;
    const resources: ResourceRequest[] = [];
    const code: IRInstance['code'] = [];
    const addRes = (r: ResourceRequest) => {
      if (!resources.some((x) => x.sym === r.sym)) resources.push(r);
    };
    for (const p of w.def.outputs) {
      addRes({ sym: outSym(id, p.id), cls: 'coreReg', lifetime: 'wire' });
    }
    const paramDef = (pid: string): ParamDef => {
      const p = w.def.params.find((x) => x.id === pid);
      if (!p) throw new Error(`${w.type} codegen asked for unknown param "${pid}"`);
      return p;
    };
    const ctx: CodegenContext = {
      sampleRate: g.globals.sampleRate,
      input(port) {
        if (!w.def.inputs.some((p) => p.id === port)) {
          throw new Error(`${w.type} codegen asked for unknown input "${port}"`);
        }
        const e = incoming.get(`${id}\u0000${port}`);
        if (e) return { sym: outSym(e.from.node, e.from.port) };
        const sym = `${id}::in.${port}.zero`;
        if (!resources.some((r) => r.sym === sym)) {
          addRes({ sym, cls: 'coreReg', lifetime: 'persistent' });
          presets.push({ sym, value: 0, format: ZERO_PRESET_FORMAT });
        }
        return { sym };
      },
      output(port) {
        if (!w.def.outputs.some((p) => p.id === port)) {
          throw new Error(`${w.type} codegen asked for unknown output "${port}"`);
        }
        return { sym: outSym(id, port) };
      },
      param(pid) {
        const p = paramDef(pid);
        const b = w.params[pid]!;
        if (b.kind === 'wire') return { sym: outSym(b.from.node, b.from.port) };
        if (b.kind !== 'const') throw new Error('unreachable: sugar expanded above');
        return { imm: constNumber(p, b.value) };
      },
      paramValue(pid) {
        const p = paramDef(pid);
        const b = w.params[pid]!;
        if (b.kind !== 'const') return undefined;
        return typeof b.value === 'number' ? clamp(p, b.value) : b.value;
      },
      alloc(local, req) {
        const sym = `${id}::${local}`;
        addRes({ ...req, sym });
        return { sym };
      },
      emit(op, ...args: Operand[]) {
        code.push({ op, args: args.map((a) => ({ ...a })) });
      },
      comment(text) {
        code.push({ comment: text });
      },
      raw(text) {
        code.push({ raw: text });
      },
    };
    try {
      w.def.codegen(ctx);
    } catch (e) {
      diagnostics.push({
        severity: 'error',
        code: 'CODEGEN_FAILED',
        message: `Something went wrong turning ${w.def.title} into chip code. This is a bug in the app, not your patch.`,
        detail: `${w.type} v${w.def.version} codegen threw: ${e instanceof Error ? e.message : String(e)}`,
        nodeId: w.owner?.nodeId ?? id,
      });
    }
    instances.push({ nodeId: id, blockType: w.type, resources, code });
  }

  return {
    ir: { irVersion: 1, name: g.globals.programName, sampleRate: g.globals.sampleRate, instances, presets },
    diagnostics,
  };
}

function shapeOf(b: Extract<ParamBinding, { kind: 'pot' }>) {
  return { min: b.min, max: b.max, curve: b.curve, smoothingMs: b.smoothingMs, invert: b.invert };
}

function constNumber(p: ParamDef, v: number | string | boolean): number {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const i = p.options?.findIndex((o) => o.value === v) ?? -1;
    return Math.max(0, i);
  }
  return toEngineering(p, clamp(p, v));
}

/**
 * Kahn's algorithm, always taking the smallest ready NodeId. If every remaining node is blocked (a cycle),
 * the smallest-id delay element is released; if the cycle has none, the smallest-id node is (the cycle is
 * already reported by validateGraph).
 */
export function topoOrder(
  ids: string[],
  deps: Array<[string, string]>,
  breaksCycle: (id: string) => boolean,
): string[] {
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [a, b] of deps) {
    if (!indeg.has(a) || !indeg.has(b) || a === b) continue;
    next.get(a)!.push(b);
    indeg.set(b, indeg.get(b)! + 1);
  }
  const remaining = new Set(ids);
  const out: string[] = [];
  const take = (id: string) => {
    remaining.delete(id);
    out.push(id);
    for (const n of next.get(id)!) indeg.set(n, indeg.get(n)! - 1);
  };
  while (remaining.size) {
    const sorted = [...remaining].sort(cmp);
    const ready = sorted.find((id) => indeg.get(id)! <= 0);
    if (ready !== undefined) {
      take(ready);
      continue;
    }
    take(sorted.find(breaksCycle) ?? sorted[0]!);
  }
  return out;
}

/** Re-exported for tests and A3 (e.g. to highlight a hidden pot's owner). */
export function hiddenOwner(nodeId: string): PortRef | undefined {
  const i = nodeId.indexOf(HIDDEN_SEP);
  return i === -1 ? undefined : { node: nodeId.slice(0, i), port: nodeId.slice(i + 1) };
}
