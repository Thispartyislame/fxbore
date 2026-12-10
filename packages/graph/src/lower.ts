import type {
  BindingShape,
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
import { MAXTEMPO_PRESET_SYM } from '@fxstudio/contracts';
import {
  choiceCount,
  dbToRatio,
  emitRateShape,
  emitShape,
  emitTapRate,
  emitTapTime,
  isDbLevel,
  isLengthParam,
  isRateParam,
  isSmoothChoice,
  MAXTEMPO_HEADER_DEFAULT,
  msToSamples,
  normalizeBound,
  paramScale,
  S15_MAX,
  easeK,
  emitEase,
  emitEaseSnap,
  TAP_LED_LONGEST_MS,
  TAP_TIMEOUT_FACTOR,
  tapScale,
  type PresetFn,
  type Taper,
} from '@fxstudio/blocks';
import { cmp, isDelayElement, type BlockDefs } from './defs.ts';
import { paramPort, wireBinding } from './ports.ts';
import { validateGraph } from './validate.ts';

/**
 * Graph -> IR lowering (CONTRACTS.md, ADR-005, ADR-009, ADR-011).
 *
 * Conventions decided here (documented for A1):
 * - Every output port gets a symbol `${nodeId}::out.${port}`: a core register with lifetime `wire`, or
 *   `persistent` when it feeds a block that runs earlier in the sample (a feedback loop cut at a block with
 *   `breaksCycles`), so the consumer reads last sample's value.
 * - An unconnected input reads a zero register `${nodeId}::in.${port}.zero`, preset to 0 in format S.31.
 * - `param(id)` for a constant folds to `{ imm }` in engineering units, clamped to the param range; dB params
 *   become a linear ratio 10^(dB/20).
 * - A bound param (wire, or pot/switch/tap/lfo sugar) reaches codegen as a register holding the NORMALIZED value
 *   described by `normalizeBound` in @fxstudio/blocks. Lowering emits the binding's shape (range, curve, invert) at the
 *   top of the owner's code into `${nodeId}::param.${id}`; the identity shape passes the source through.
 * - pot/switch/tap/lfo sugar expands into a hidden control node `${nodeId}#${paramId}` (control.pot,
 *   control.switch, control.tap, control.lfo) that runs before its owner.
 * - Blocks call `ctx.preset(target, value, format)` to request a header preset (ADR-013); presets land in
 *   `IR.presets`.
 * - Order: Kahn topological sort, ties broken by NodeId string compare. A feedback loop is cut at the
 *   lowest-id block with `breaksCycles`.
 */

export const HIDDEN_SEP = '#';
const ZERO_PRESET_FORMAT = 'S.31'; // DS_V1 p.10, IS p.9: core registers are 32-bit S.31.
const ACC_OP: Operand = { phys: 'ACC32' };

interface WorkNode {
  id: string;
  type: string;
  def: BlockDef;
  /** User-facing title for generated-code comments (ADR-014). */
  title: string;
  /** Effective bindings for every param of `def` (defaults filled in, sugar replaced by wires). */
  params: Record<string, ParamBinding>;
  /** For hidden control nodes: the user node + param it feeds. */
  owner?: { nodeId: string; paramId: string };
}

type Wire = Extract<ParamBinding, { kind: 'wire' }>;

export function outSym(nodeId: string, port: string): string {
  return `${nodeId}::out.${port}`;
}

export { dbToRatio };

function clamp(p: ParamDef, v: number): number {
  let x = v;
  if (p.min !== undefined && x < p.min) x = p.min;
  if (p.max !== undefined && x > p.max) x = p.max;
  return x;
}

function toEngineering(p: ParamDef, v: number): number {
  return p.unit === 'dB' ? dbToRatio(v) : v;
}

const SUGAR_BLOCK = {
  pot: 'control.pot',
  switch: 'control.switch',
  tap: 'control.tap',
  lfo: 'control.lfo',
} as const;
const SUGAR_WORDS = {
  pot: 'a pot',
  switch: 'a footswitch',
  tap: 'tap tempo',
  lfo: 'a wobble (LFO)',
} as const;

/** Expand one sugar binding into a hidden node's params plus the shape the owner applies. */
function expandSugar(
  b: Exclude<ParamBinding, { kind: 'const' } | { kind: 'wire' }>,
  p: ParamDef,
  hiddenDef: BlockDef,
  warn: (code: string, message: string, detail: string) => void,
): { params: Record<string, ParamBinding>; shape: BindingShape } {
  const c = (value: number | string | boolean): ParamBinding => ({ kind: 'const', value });
  switch (b.kind) {
    case 'pot':
      return {
        params: { index: c(b.index + 1), smooth: c(b.smoothingMs > 0) },
        shape: { min: b.min, max: b.max, curve: b.curve, smoothingMs: 0, invert: b.invert },
      };
    case 'switch':
      return {
        params: { index: c(b.index + 1), mode: c('momentary') },
        shape: { min: b.off, max: b.on, curve: 'linear', smoothingMs: 0, invert: false },
      };
    case 'tap': {
      // ADR-023. A time (ms) follows the tapped time P and a rate (Hz) makes one cycle per tap (1/P), both clamped
      // to the binding's range; the owner undoes the tap block's scale exactly (emitTapTime / emitTapRate, see the
      // wire loop below), so curve and invert don't apply. The hidden tap block's Longest time is the longest
      // time that matters: the binding's top for a time, one cycle of its slowest rate for a speed. Other units
      // keep the old mapping: the range spread across the tap block's default Longest time.
      if (b.smoothingMs > 0)
        warn(
          'BINDING_SMOOTHING_IGNORED',
          'Smoothing on tap tempo is ignored for now.',
          'tap binding smoothingMs is not lowered yet.',
        );
      const r = hiddenDef.params.find((q) => q.id === 'range');
      const longest = (ms: number) => Math.min(r?.max ?? ms, Math.max(r?.min ?? ms, ms));
      const lo = Math.min(b.min, b.max);
      const hi = Math.max(b.min, b.max);
      const exact = { min: lo, max: hi, curve: 'linear' as const, smoothingMs: 0, invert: false };
      if (p.unit === 'ms') return { params: { range: c(longest(hi)) }, shape: exact };
      if (p.unit === 'Hz') {
        const slowest = lo > 0 ? lo : Math.max(p.min ?? 0, 1e-3);
        return { params: { range: c(longest(1000 / slowest)) }, shape: exact };
      }
      return {
        params: {},
        shape: { min: b.min, max: b.max, curve: b.curve, smoothingMs: 0, invert: b.invert },
      };
    }
    case 'lfo': {
      if (b.shape !== 'sine') {
        warn(
          'BINDING_NOT_SUPPORTED',
          `Only the smooth (sine) wobble shape works so far, so ${p.label} uses a sine wave for now.`,
          `lfo binding shape '${b.shape}' is not lowered yet; using sine.`,
        );
      }
      return {
        params: { rate: c(b.rateHz), waveform: c('sine') },
        shape: { min: b.min, max: b.max, curve: b.curve, smoothingMs: 0, invert: b.invert },
      };
    }
  }
}

/**
 * Validation errors that would make codegen write broken assembly (a pot named POT3.27, an immediate of NaN):
 * lowering then emits no instances at all, so nothing downstream can assemble or play a wrong program.
 */
const REFUSE_TO_LOWER = new Set(['PARAM_NOT_WHOLE_NUMBER', 'PARAM_BAD_VALUE']);

export function lower(g: PatchGraph, defs: BlockDefs): { ir: IR; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = validateGraph(g, defs);
  const header = { irVersion: 1, name: g.globals.programName, sampleRate: g.globals.sampleRate } as const;
  if (diagnostics.some((d) => d.severity === 'error' && REFUSE_TO_LOWER.has(d.code))) {
    return { ir: { ...header, instances: [], presets: [] }, diagnostics };
  }
  const work = new Map<string, WorkNode>();
  const deps: Array<[string, string]> = [];

  // 1. Collect nodes (sorted for determinism) and expand binding sugar into hidden control nodes.
  const nodes = [...g.nodes].sort((a, b) => cmp(a.id, b.id));
  for (const node of nodes) {
    const def = defs.get(node.type);
    if (!def || work.has(node.id)) continue; // reported by validateGraph
    // A node saved by an older block version runs its migrate hook first (as loadProject does), so a graph built
    // in memory with old params (e.g. a 0-based pot number) still lowers to what it meant.
    const saved =
      def.migrate && typeof node.typeVersion === 'number' && node.typeVersion < def.version
        ? def.migrate(node.params, node.typeVersion)
        : node.params;
    const params: Record<string, ParamBinding> = {};
    for (const p of def.params) {
      const b: ParamBinding = saved[p.id] ?? { kind: 'const', value: p.default };
      const where = { nodeId: node.id, paramId: p.id };
      if (b.kind === 'const' || b.kind === 'wire' || !p.bindable) {
        // Non-bindable params with a binding are reported by validateGraph; they keep their default.
        params[p.id] = b.kind === 'const' || p.bindable ? b : { kind: 'const', value: p.default };
        continue;
      }
      const hiddenDef = defs.get(SUGAR_BLOCK[b.kind]);
      if (!hiddenDef) {
        diagnostics.push({
          severity: 'error',
          code: 'BINDING_NO_CONTROL_BLOCK',
          message: `${p.label} is set to follow ${SUGAR_WORDS[b.kind]}, but that control block is missing from this app.`,
          detail: `Block type ${SUGAR_BLOCK[b.kind]} is not in the block library; cannot expand '${b.kind}' binding.`,
          ...where,
        });
        params[p.id] = { kind: 'const', value: p.default };
        continue;
      }
      const warn = (code: string, message: string, detail: string) =>
        diagnostics.push({ severity: 'warning', code, message, detail, ...where });
      const { params: hp, shape } = expandSugar(b, p, hiddenDef, warn);
      const hid = `${node.id}${HIDDEN_SEP}${p.id}`;
      const hiddenParams: Record<string, ParamBinding> = {};
      for (const q of hiddenDef.params) hiddenParams[q.id] = hp[q.id] ?? { kind: 'const', value: q.default };
      work.set(hid, {
        id: hid,
        type: hiddenDef.type,
        def: hiddenDef,
        title: `${node.label ?? def.title}: ${p.label} (${hiddenDef.title})`,
        owner: { nodeId: node.id, paramId: p.id },
        params: hiddenParams,
      });
      deps.push([hid, node.id]);
      params[p.id] = { kind: 'wire', from: { node: hid, port: 'out' }, ...shape };
    }
    work.set(node.id, { id: node.id, type: node.type, def, title: node.label ?? def.title, params });
  }

  // 2. Valid edges only (one per input, endpoints known). Edges into param ports act as wire bindings.
  const incoming = new Map<string, GraphEdge>();
  for (const e of [...g.edges].sort((a, b) => cmp(a.id, b.id))) {
    const f = work.get(e.from.node);
    const t = work.get(e.to.node);
    if (!f || !t || f === t) continue;
    if (!f.def.outputs.some((p) => p.id === e.from.port)) continue;
    const pp = paramPort(t.def, e.to.port);
    if (pp) {
      if (t.params[pp.id]?.kind === 'const') t.params[pp.id] = wireBinding(e.from, pp, undefined, t.type);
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
      if (b.kind === 'wire' && work.has(b.from.node) && b.from.node !== w.id) deps.push([b.from.node, w.id]);
    }
  }

  // 3. Topological order; outputs read by an earlier block (feedback) must persist to the next sample.
  const order = topoOrder([...work.keys()], deps, (id) => isDelayElement(work.get(id)!.def));
  const pos = new Map(order.map((id, i) => [id, i]));
  const persistentOut = new Set<string>();
  for (const e of incoming.values()) {
    if (pos.get(e.from.node)! >= pos.get(e.to.node)!) persistentOut.add(outSym(e.from.node, e.from.port));
  }
  for (const w of work.values()) {
    for (const b of Object.values(w.params)) {
      if (b.kind === 'wire' && pos.has(b.from.node) && pos.get(b.from.node)! >= pos.get(w.id)!) {
        persistentOut.add(outSym(b.from.node, b.from.port));
      }
    }
  }

  // ADR-030: a setting that follows a switch must not jump within one sample. A number setting reads the switch
  // through an ease (one per switch, shared by all its number settings); a choice fades its block out, changes, and
  // fades back in (emitChoiceFade).
  const isSwitch = (nodeId: string) => work.get(nodeId)?.type === 'control.switch';
  const easedSwitches = new Set<string>();
  for (const w of work.values()) {
    for (const p of w.def.params) {
      const b = w.params[p.id]!;
      if (b.kind === 'wire' && isSwitch(b.from.node) && !choiceCount(p)) easedSwitches.add(b.from.node);
    }
  }
  let firstUsed = false;
  const useFirst = (): Operand => {
    firstUsed = true;
    return { sym: FIRST_SAMPLE_SYM };
  };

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
    const emit = (op: string, ...args: Operand[]) => {
      code.push({ op, args: args.map((a) => ({ ...a })) });
    };
    for (const p of w.def.outputs) {
      const sym = outSym(id, p.id);
      addRes({ sym, cls: 'coreReg', lifetime: persistentOut.has(sym) ? 'persistent' : 'wire' });
    }
    const paramDef = (pid: string): ParamDef => {
      const p = w.def.params.find((x) => x.id === pid);
      if (!p) throw new Error(`${w.type} codegen asked for unknown param "${pid}"`);
      return p;
    };

    // Bound params: apply the binding shape up front, so codegen sees a ready normalized register.
    const boundOperand = new Map<string, Operand>();
    const fades: Operand[] = [];
    for (const p of w.def.params) {
      const b = w.params[p.id]!;
      if (b.kind !== 'wire') continue;
      let src: Operand = { sym: outSym(b.from.node, b.from.port) };
      const from = work.get(b.from.node);
      if (from?.type === 'control.switch') {
        if (!choiceCount(p)) src = { sym: switchEasedSym(from.id) };
        else if (!isSmoothChoice(w.type, p) && w.def.outputs.some((o) => o.type === 'audio')) {
          const fade = emitChoiceFade(
            emit,
            code,
            addRes,
            presets,
            useFirst(),
            id,
            p,
            src,
            g.globals.sampleRate,
          );
          src = fade.held;
          fades.push(fade.gain);
        }
      }
      const dst: Operand = { sym: `${id}::param.${p.id}` };
      if (from?.type === 'control.tap' && (p.unit === 'ms' || p.unit === 'Hz')) {
        // A time or a rate on tap tempo (ADR-023), from a Tap binding or a wired Tap Tempo block.
        const t = tapScale(tapLongestMs(from), g.globals.sampleRate);
        const range = {
          perSample: t.perSample,
          fs: g.globals.sampleRate,
          scale: paramScale(p),
          lo: normalizeBound(w.type, p, Math.min(b.min, b.max)),
          hi: normalizeBound(w.type, p, Math.max(b.min, b.max)),
        };
        if (p.unit === 'Hz') {
          code.push({ comment: `${p.label}: one cycle per tap (1 / tap time)` });
          emitTapRate(emit, src, dst, range);
        } else {
          code.push({ comment: `${p.label}: the time between taps` });
          emitTapTime(emit, src, dst, range);
        }
        addRes({ sym: dst.sym, cls: 'coreReg', lifetime: 'sample' });
        boundOperand.set(p.id, dst);
        continue;
      }
      const shape = normalizedShape(w.type, p, b, (code, message, detail) =>
        diagnostics.push({ severity: 'warning', code, message, detail, nodeId: id, paramId: p.id }),
      );
      const startLen = code.length;
      code.push({ comment: `${p.label}: shape the control signal` });
      // An LFO rate is shaped so its slow end is as accurate as its fast end (emitRateShape); a delay length the
      // same way, with its scale rounded to the nearest step, so its shortest time is exact too.
      const shaped = isRateParam(w.type, p)
        ? emitRateShape(emit, src, dst, shape)
        : isLengthParam(w.type, p)
          ? emitRateShape(emit, src, dst, shape, 'nearest')
          : emitShape(emit, src, dst, shape);
      if (shaped) {
        addRes({ sym: dst.sym, cls: 'coreReg', lifetime: 'sample' });
        boundOperand.set(p.id, dst);
      } else {
        code.length = startLen;
        boundOperand.set(p.id, src);
      }
    }

    const preset: PresetFn = (target, value, format) => {
      if (!('sym' in target)) throw new Error(`${w.type} codegen: presets need a symbol operand`);
      presets.push({ sym: target.sym, value, format });
    };
    const ctx: CodegenContext = {
      sampleRate: g.globals.sampleRate,
      preset,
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
        const bound = boundOperand.get(pid);
        if (bound) return { ...bound };
        const b = w.params[pid]!;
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
      emit,
      comment(text) {
        code.push({ comment: text });
      },
      raw(text) {
        code.push({ raw: text });
      },
    };
    try {
      w.def.codegen(ctx);
      if (easedSwitches.has(id))
        emitSwitchEase(emit, code, addRes, presets, useFirst(), id, g.globals.sampleRate);
      for (const gain of fades) {
        for (const o of w.def.outputs) {
          if (o.type !== 'audio') continue;
          const out: Operand = { sym: outSym(id, o.id) };
          code.push({ comment: `${o.label}: faded while a choice on a switch changes (ADR-030)` });
          emit('multrr', out, gain);
          emit('cpy_cc', out, ACC_OP);
        }
      }
    } catch (e) {
      diagnostics.push({
        severity: 'error',
        code: 'CODEGEN_FAILED',
        message: `Something went wrong turning ${w.def.title} into chip code. This is a bug in the app, not your patch.`,
        detail: `${w.type} v${w.def.version} codegen threw: ${e instanceof Error ? e.message : String(e)}`,
        nodeId: w.owner?.nodeId ?? id,
      });
    }
    instances.push({ nodeId: id, blockType: w.type, title: w.title, resources, code });
  }

  raiseMaxTempo(instances, work, g.globals.sampleRate, diagnostics, presets);
  if (addBypass(instances, presets, g.globals.sampleRate, { sym: FIRST_SAMPLE_SYM })) firstUsed = true;
  if (firstUsed) endFirstSample(instances, presets);

  return {
    ir: { ...header, instances, presets },
    diagnostics,
  };
}

/** A Tap Tempo block's Longest time in ms, clamped to its range as its codegen sees it (paramValue). */
function tapLongestMs(w: WorkNode): number {
  const r = w.def.params.find((q) => q.id === 'range');
  const b = w.params['range'];
  const v = b?.kind === 'const' && typeof b.value === 'number' ? b.value : Number(r?.default ?? 0);
  return r ? clamp(r, v) : v;
}

/** Does this LED block blink with the tap tempo (Mode fixed on tap, or on a control)? */
function ledUsesTap(w: WorkNode): boolean {
  const m = w.params['mode'];
  return !!m && (m.kind !== 'const' || m.value === 'tap');
}

/**
 * Taps further apart than MAXTEMPO samples start over (IS p.48, DS_V1 p.17), and the program header's MAXTEMPO
 * is 32767 (0.68 s at 48 kHz, 0.34 s at 96 kHz). ADR-023: a tap user must never wait longer than that. The
 * program needs twice the longest Longest time of its Tap Tempo blocks (taps up to twice as slow still count and
 * read as the longest), and 2 s for an LED blinking with the tap tempo; when that is more than 32767 samples, the
 * program header presets MAXTEMPO (`.sreg MAXTEMPO n`, settable: IS v1.2 p.41, header SFR word 7; no
 * instructions, ADR-024). A count the 32-bit
 * register can't hold is refused with a plain message (it takes a sample rate in the tens of MHz).
 */
function raiseMaxTempo(
  instances: IRInstance[],
  work: Map<string, WorkNode>,
  fs: number,
  diagnostics: Diagnostic[],
  presets: IR['presets'],
): void {
  let need = 0;
  let first: IRInstance | undefined;
  for (const inst of instances) {
    const w = work.get(inst.nodeId);
    if (!w) continue;
    let samples = 0;
    let ms = 0;
    if (w.type === 'control.tap') {
      ms = TAP_TIMEOUT_FACTOR * tapLongestMs(w);
      samples = TAP_TIMEOUT_FACTOR * msToSamples(tapLongestMs(w), fs);
    } else if (w.type === 'output.led' && ledUsesTap(w)) {
      ms = TAP_LED_LONGEST_MS;
      samples = msToSamples(ms, fs);
    } else continue;
    if (samples > 2 ** 31 - 1) {
      diagnostics.push({
        severity: 'error',
        code: 'TAP_TOO_SLOW',
        message: `At ${fs / 1000} kHz the chip can't wait ${ms / 1000} seconds between taps. Use a shorter Longest time or a lower sample rate.`,
        detail: `MAXTEMPO would need ${samples} samples; it is a 32-bit register (IS v1.2 p.41).`,
        nodeId: w.owner?.nodeId ?? w.id,
      });
      continue;
    }
    first ??= inst;
    need = Math.max(need, samples);
  }
  if (!first || need <= MAXTEMPO_HEADER_DEFAULT) return;
  first.code.unshift({
    comment: `Tap tempo: wait up to ${need} samples between taps (MAXTEMPO, set in the header)`,
  });
  presets.push({ sym: MAXTEMPO_PRESET_SYM, value: need, format: 'int' });
}

/** How long the footswitch takes to fade between the effect and the clean input, 10 % to 90 % (ADR-028). */
export const BYPASS_FADE_MS = 5;
/** Coefficient of each of the two one-poles (emitEase) whose 10-90 % time is BYPASS_FADE_MS. */
export function bypassK(fs: number): number {
  return easeK(BYPASS_FADE_MS, fs);
}
/** The register that holds how far the pedal is bypassed (0 = effect, about 1.0 = clean). '#' keeps it apart. */
export const BYPASS_SYM = `${HIDDEN_SEP}bypass::amount`;
/** The first of the two easing stages in front of BYPASS_SYM. */
export const BYPASS_EASE_SYM = `${HIDDEN_SEP}bypass::ease`;
const OUT_TO_IN: Record<string, string> = { OUT0: 'IN0', OUT1: 'IN1' }; // IS p.40: IN0/IN1 SFRs 0/1, OUT0/OUT1 4/5

/**
 * ADR-028: the footswitch (ENABLE pin) is only an input the program reads, SWITCH bit 15 ENABLEDB, "ENABLE pin
 * debounced level" (DS_V1 p.18). Nothing bypasses the chip by itself, so every Output block's write to OUT0/OUT1
 * becomes a crossfade between the effect (wet) and the chip input of the same channel (dry: IN0 for left, IN1 for
 * right, read directly so it doesn't depend on an Input block):
 *   out = wet - h * wet + h * dry
 * h is how far the pedal is bypassed (h = 1 - g in ADR-028's terms). Once per program, before the first Output, the
 * target (0 while on, 0x7FFFFFFF while off) eases into h through two one-poles in a row, 10-90 % in BYPASS_FADE_MS
 * (emitEase in @fxstudio/blocks). A single one-pole, as ADR-028 first said, starts with a sudden change of slope that
 * measured up to 36x the second difference of a clean low note; two in a row start and end gently.
 *   CPY_CS ACC32, SWITCH     (IS p.23; SWITCH is SFR 9, IS p.40)
 *   ANDI ACC32, 0x8000       (IS p.31)  ENABLEDB, bit 15 (DS_V1 p.18)
 *   XORI ACC32, 0x8000       (IS p.31)  set while the pedal is off
 *   SLS ACC32, 16            (IS p.16)  0x8000 << 16 overflows and saturates to 0x7FFFFFFF; 0 stays 0: the target
 *   CPY_CC target, ACC32     (IS p.23)
 *   emitEaseSnap, 6 instructions (ADR-030): on the program's first sample both stages jump to the target, so a
 *                                program loaded while the pedal is off starts off, with no burst of the effect
 *   emitEase, 8 instructions  -> h (two persistent registers, both preset to 0 in the header, .CREG IS p.45)
 * The multiplies keep the 32 MSBs (IS p.20-21; floor in our emulator), so h falls all the way to exactly 0 while the
 * pedal is on, and every Output then writes the effect bit for bit as before. While off, h settles a few dozen
 * steps below 0x7FFFFFFF: a few 1e-8 of the effect still leak through (measured about -147 dB).
 * Per channel (wet in register w). The dry part is multiplied on its own, so nothing overflows, as wet - dry could:
 *   MULTRR w, h; SUBS w, ACC32; CPY_CC t, ACC32   (IS p.20, p.15, p.23)  t = wet - h * wet
 *   CPY_CS ACC32, INn; MULTRR ACC32, h            (IS p.23, p.20)        h * dry
 *   ADDS ACC32, t; CPY_SC OUTn, ACC32             (IS p.15, p.24)
 * Cost: 19 instructions once (12 before ADR-030), 7 per channel instead of 1, two persistent and two temporary core
 * registers, plus the first-sample flag (endFirstSample).
 * UNVERIFIED: that ENABLEDB reads 1 while the pedal is on (DS_V1 p.18 gives only "debounced level"), and whether a
 * given pedal also has a relay or true bypass; if it does, this bypass is never heard but does no harm.
 */
function addBypass(instances: IRInstance[], presets: IRPreset[], fs: number, firstSample: Operand): boolean {
  const h: Operand = { sym: BYPASS_SYM };
  const s1: Operand = { sym: BYPASS_EASE_SYM };
  const acc: Operand = { phys: 'ACC32' };
  let first = true;
  for (const inst of instances) {
    if (inst.blockType !== 'io.output') continue;
    const code: IRInstance['code'] = [];
    const tSym = `${inst.nodeId}::bypass.wetpart`;
    const t: Operand = { sym: tSym };
    const op = (o: string, ...args: Operand[]) => code.push({ op: o, args: args.map((a) => ({ ...a })) });
    for (const line of inst.code) {
      const dst = 'op' in line && line.op === 'cpy_sc' ? line.args[0] : undefined;
      const dry = dst && 'phys' in dst ? OUT_TO_IN[dst.phys] : undefined;
      if (!('op' in line) || !dst || !dry) {
        code.push(line);
        continue;
      }
      const wet = line.args[1]!;
      if (first) {
        first = false;
        for (const sym of [BYPASS_EASE_SYM, BYPASS_SYM]) {
          inst.resources.push({ sym, cls: 'coreReg', lifetime: 'persistent' });
          presets.push({ sym, value: 0, format: ZERO_PRESET_FORMAT });
        }
        const target: Operand = { sym: `${inst.nodeId}::bypass.target` };
        inst.resources.push({ sym: target.sym, cls: 'coreReg', lifetime: 'sample' });
        code.push({ comment: 'Footswitch: fade toward the clean input while the pedal is off (ENABLE)' });
        op('cpy_cs', acc, { phys: 'SWITCH' });
        op('andi', acc, { imm: 0x8000 });
        op('xori', acc, { imm: 0x8000 });
        op('sls', acc, { imm: 16 });
        op('cpy_cc', target, acc);
        code.push({ comment: 'Footswitch: on the first sample, start where the footswitch is (ADR-030)' });
        emitEaseSnap(op, firstSample, s1, h, target);
        emitEase(op, s1, h, bypassK(fs), target);
      }
      if (!inst.resources.some((r) => r.sym === tSym)) {
        inst.resources.push({ sym: tSym, cls: 'coreReg', lifetime: 'sample' });
      }
      code.push({
        comment: `${dry === 'IN0' ? 'Left' : 'Right'}: the effect, or the clean input (${dry}) while off`,
      });
      op('multrr', wet, h);
      op('subs', wet, acc);
      op('cpy_cc', t, acc);
      op('cpy_cs', acc, { phys: dry });
      op('multrr', acc, h);
      op('adds', acc, t);
      op('cpy_sc', dst, acc);
    }
    inst.code = code;
  }
  return !first;
}

/** The register that holds all ones on the program's first sample and 0 after it (ADR-030). */
export const FIRST_SAMPLE_SYM = `${HIDDEN_SEP}start::first`;

/**
 * ADR-030: the first-sample flag. Preset to all ones in the header (`.creg rN -1` is stored as raw bits, ADR-012
 * probes), cleared at the very end of the program's code, after every reader:
 *   XOR first, first; CPY_CC first, ACC32   (IS p.31, p.23)
 * 2 instructions and one persistent core register per program.
 */
function endFirstSample(instances: IRInstance[], presets: IRPreset[]): void {
  const last = instances[instances.length - 1];
  if (!last) return;
  const first: Operand = { sym: FIRST_SAMPLE_SYM };
  last.resources.push({ sym: FIRST_SAMPLE_SYM, cls: 'coreReg', lifetime: 'persistent' });
  presets.push({ sym: FIRST_SAMPLE_SYM, value: -1, format: 'int' });
  last.code.push({ comment: 'The first sample is over (ADR-030)' });
  last.code.push({ op: 'xor', args: [{ ...first }, { ...first }] });
  last.code.push({ op: 'cpy_cc', args: [{ ...first }, { ...ACC_OP }] });
}

/** How long a number setting takes to follow a switch, 10 % to 90 % (ADR-030). */
export const SWITCH_EASE_MS = 5;
/** How long a block fades out (and back in) when a choice on a switch changes, 10 % to 90 % (ADR-030). */
export const CHOICE_FADE_MS = 2;
/** A choice changes once its block has faded below this (2^-12, -72 dB) (ADR-030). */
export const CHOICE_QUIET = 1 / 4096;

/** The register that holds a switch's eased output (ADR-030). */
export function switchEasedSym(nodeId: string): string {
  return `${nodeId}::out.eased`;
}

type AddRes = (r: ResourceRequest) => void;
type EmitFn = (op: string, ...args: Operand[]) => void;

/**
 * ADR-030: a switch block (or a switch binding's hidden one) that drives a number setting eases its 0 / full output
 * through two one-poles in a row (emitEase), 10-90 % in SWITCH_EASE_MS, into switchEasedSym; every number setting
 * the switch drives reads that instead of the raw output. On the first sample the ease starts where the switch is
 * (emitEaseSnap). 14 instructions and two persistent core registers per switch. Choice settings keep the raw output.
 */
function emitSwitchEase(
  emit: EmitFn,
  code: IRInstance['code'],
  addRes: AddRes,
  presets: IRPreset[],
  first: Operand,
  id: string,
  fs: number,
): void {
  const out: Operand = { sym: outSym(id, 'out') };
  const s1: Operand = { sym: `${id}::out.ease` };
  const s2: Operand = { sym: switchEasedSym(id) };
  for (const s of [s1, s2]) {
    addRes({ sym: s.sym, cls: 'coreReg', lifetime: 'persistent' });
    presets.push({ sym: s.sym, value: 0, format: ZERO_PRESET_FORMAT });
  }
  code.push({
    comment: `Ease the switch over ${SWITCH_EASE_MS} ms, so the settings it moves don't click (ADR-030)`,
  });
  emitEaseSnap(emit, first, s1, s2, out);
  emitEase(emit, s1, s2, easeK(SWITCH_EASE_MS, fs), out);
}

/**
 * ADR-030: a choice (filter type, number of stages, ...) on a switch can't move gradually, so the block fades out,
 * the choice changes while it is silent, and the block fades back in. `raw` is the switch's 0 / full output; `held`
 * is the choice the block uses; `gain` (preset full) multiplies each of the block's audio outputs afterwards.
 *   held changes to raw when last sample's gain was below CHOICE_QUIET, or on the first sample:
 *     ADDSI gain, -CHOICE_QUIET; SRA ACC32, 31; OR ACC32, first; CPY_CC m, ACC32   (IS p.15, p.17, p.30, p.23)
 *     XOR raw, held; AND ACC32, m; XOR ACC32, held; CPY_CC held, ACC32           (IS p.31, p.30, p.31, p.23)
 *   the gain's target is full while held = raw, else 0:
 *     XOR raw, held; SR ACC32, 30; XORI ACC32, 1; SLS ACC32, 31                  (IS p.31, p.17, p.31, p.16)
 *     (raw and held are 0 or 0x7FFFFFFF: 0x7FFFFFFF >> 30 = 1; 1 << 31 saturates to 0x7FFFFFFF)
 *   emitEase, 10-90 % in CHOICE_FADE_MS -> gain
 * 20 instructions, then 2 per audio output (MULTRR out, gain; CPY_CC out, ACC32: IS p.20, p.23); three persistent
 * core registers and one temporary.
 */
function emitChoiceFade(
  emit: EmitFn,
  code: IRInstance['code'],
  addRes: AddRes,
  presets: IRPreset[],
  first: Operand,
  id: string,
  p: ParamDef,
  raw: Operand,
  fs: number,
): { held: Operand; gain: Operand } {
  const held: Operand = { sym: `${id}::param.${p.id}.held` };
  const s1: Operand = { sym: `${id}::fade.${p.id}.ease` };
  const gain: Operand = { sym: `${id}::fade.${p.id}` };
  const m: Operand = { sym: `${id}::fade.${p.id}.now` };
  addRes({ sym: held.sym, cls: 'coreReg', lifetime: 'persistent' });
  presets.push({ sym: held.sym, value: 0, format: ZERO_PRESET_FORMAT });
  for (const s of [s1, gain]) {
    addRes({ sym: s.sym, cls: 'coreReg', lifetime: 'persistent' });
    presets.push({ sym: s.sym, value: 2 ** 31 - 1, format: 'int' });
  }
  addRes({ sym: m.sym, cls: 'coreReg', lifetime: 'sample' });
  code.push({ comment: `${p.label}: change only while faded out (ADR-030)` });
  emit('addsi', gain, { imm: -CHOICE_QUIET });
  emit('sra', ACC_OP, { imm: 31 });
  emit('or', ACC_OP, first);
  emit('cpy_cc', m, ACC_OP);
  emit('xor', raw, held);
  emit('and', ACC_OP, m);
  emit('xor', ACC_OP, held);
  emit('cpy_cc', held, ACC_OP);
  code.push({
    comment: `${p.label}: fade out over ${CHOICE_FADE_MS} ms when the switch moves, back in once changed`,
  });
  emit('xor', raw, held);
  emit('sr', ACC_OP, { imm: 30 });
  emit('xori', ACC_OP, { imm: 1 });
  emit('sls', ACC_OP, { imm: 31 });
  emitEase(emit, s1, gain, easeK(CHOICE_FADE_MS, fs));
  return { held, gain };
}

/** Binding shape (engineering units) -> normalized emitShape input, clamped to what S.15 can express. */
function normalizedShape(
  type: string,
  p: ParamDef,
  b: Wire,
  warn: (code: string, message: string, detail: string) => void,
): { lo: number; hi: number; taper: Taper; invert: boolean } {
  let taper: Taper = 'linear';
  if (typeof b.curve === 'string') taper = b.curve;
  else {
    warn(
      'BINDING_NOT_SUPPORTED',
      `Custom curves aren't supported yet, so ${p.label} uses a straight (linear) curve for now.`,
      'Binding with curve.points: custom curves are not lowered yet; using linear.',
    );
  }
  // Choices are picked by equal zones of the control's travel; a curve would only move the zone edges.
  if (choiceCount(p)) taper = 'linear';
  const norm = (v: number): number => normalizeBound(type, p, v);
  let lo = norm(b.min);
  let hi = norm(b.max);
  const ratioDb = p.unit === 'dB' && !isDbLevel(type, p);
  if (ratioDb && (lo > 1 + 1e-9 || hi > 1 + 1e-9)) {
    warn(
      'BOUND_GAIN_CAPPED',
      `When ${p.label} is controlled by another block it can only turn the sound down, not up. It stops at 0 dB. Use a fixed setting for a boost.`,
      `Bound dB params are multiplied with MULTRR (IS p.20, S.31 x S.31), so the ratio must stay below 1.0; range ${b.min}..${b.max} dB capped at ${S15_MAX}.`,
    );
  }
  if (ratioDb) {
    // 0 dB is a ratio of exactly 1.0, which S.31 can't hold; 0.99997 is within 0.0003 dB of it.
    lo = Math.min(lo, S15_MAX);
    hi = Math.min(hi, S15_MAX);
  }
  return { lo, hi, taper, invert: b.invert };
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

/** For tests and A3 (e.g. to highlight a hidden control's owner). */
export function hiddenOwner(nodeId: string): PortRef | undefined {
  const i = nodeId.indexOf(HIDDEN_SEP);
  return i === -1 ? undefined : { node: nodeId.slice(0, i), port: nodeId.slice(i + 1) };
}
