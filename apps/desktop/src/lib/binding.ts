/**
 * The universal parameter binding UI's model (brief §4.2). Pure functions over the contract `ParamBinding`.
 *
 * pot/switch/tap/lfo bindings are sugar (ADR-011, ADR-013): lowering expands each into a hidden control block.
 * Their `index` is 0-based in the file; users always see it 1-based ("Knob 1" is `index: 0`).
 */
import type { BindingShape, Curve, GraphNode, ParamBinding, ParamDef, PatchGraph } from '@fxstudio/contracts';
import { formatValue } from './format.ts';

export type SourceKind = 'const' | 'pot' | 'switch' | 'lfo' | 'tap';
export type Sugar = Extract<ParamBinding, { kind: 'pot' | 'switch' | 'lfo' | 'tap' }>;

export const KNOB_COUNT = 6;
export const SWITCH_COUNT = 5;

/** Names for the "Controlled by" menu, in the order shown. */
export const SOURCE_LABELS: Record<SourceKind, string> = {
  const: 'Fixed value',
  pot: 'A knob',
  switch: 'A switch',
  lfo: 'A wobble (LFO)',
  tap: 'Tap tempo',
};

export const CURVE_LABELS: Record<'linear' | 'log' | 'antilog', string> = {
  linear: 'Even (linear)',
  log: 'Slow start (log)',
  antilog: 'Fast start (antilog)',
};

/** Smoothing the app stores when "Smooth" is ticked. Lowering only reads it as on/off for knobs (control.pot). */
export const SMOOTHING_ON_MS = 10;

/** Only number params marked `bindable` can follow a control (structural params must stay fixed). */
export function isBindable(p: ParamDef): boolean {
  return p.kind === 'number' && p.bindable;
}

export function isSugar(b: ParamBinding | undefined): b is Sugar {
  return !!b && (b.kind === 'pot' || b.kind === 'switch' || b.kind === 'lfo' || b.kind === 'tap');
}

/** "Knob 2", "Switch 1", "LFO 2 Hz", "Tap tempo": what a sugar binding follows, numbered from 1. */
export function sugarSourceText(b: Sugar): string {
  switch (b.kind) {
    case 'pot':
      return `Knob ${b.index + 1}`;
    case 'switch':
      return `Switch ${b.index + 1}`;
    case 'lfo':
      return `LFO ${formatValue(b.rateHz, 'Hz')}`;
    case 'tap':
      return 'Tap tempo';
  }
}

/**
 * The range a new binding starts with: the whole param range, except that a bound dB param can only turn the
 * sound down (lowering caps it at 0 dB, A2's BOUND_GAIN_CAPPED), so the range stops at 0 dB.
 */
export function defaultRange(p: ParamDef): { min: number; max: number } {
  const min = p.min ?? 0;
  let max = p.max ?? 1;
  if (p.unit === 'dB') max = Math.min(max, 0);
  return { min, max: Math.max(min, max) };
}

/** Volume and frequency feel even on a "slow start" curve; everything else starts linear. */
export function defaultCurve(p: ParamDef): Curve {
  return p.unit === 'dB' || p.taper === 'log' ? 'log' : 'linear';
}

/** The shape fields of a binding, if it has them. */
export function shapeOf(b: ParamBinding | undefined): BindingShape | undefined {
  if (!b || b.kind === 'const' || b.kind === 'switch') return undefined;
  return { min: b.min, max: b.max, curve: b.curve, smoothingMs: b.smoothingMs, invert: b.invert };
}

/** Lowest knob (or switch) number no other sugar binding in the graph uses yet, else the first one. */
export function firstFreeIndex(
  g: PatchGraph,
  kind: 'pot' | 'switch',
  except?: { node: string; param: string },
) {
  const used = new Set<number>();
  for (const n of g.nodes) {
    for (const [pid, b] of Object.entries(n.params)) {
      if (except && n.id === except.node && pid === except.param) continue;
      if (b.kind === kind) used.add(b.index);
    }
  }
  const count = kind === 'pot' ? KNOB_COUNT : SWITCH_COUNT;
  for (let i = 0; i < count; i++) if (!used.has(i)) return i;
  return 0;
}

/**
 * A binding of `kind` for param `p`, keeping what still makes sense from the current one (range, curve,
 * invert). `constValue` is the fixed value to fall back to (switching back to "Fixed value", or a switch's
 * "off" value).
 */
export function makeBinding(
  kind: SourceKind,
  p: ParamDef,
  current: ParamBinding | undefined,
  constValue: number,
  freeIndex: { pot: number; switch: number },
): ParamBinding {
  if (kind === 'const') return { kind: 'const', value: constValue };
  const range = defaultRange(p);
  const prev = shapeOf(current);
  const shape: BindingShape = prev ?? {
    min: range.min,
    max: range.max,
    curve: defaultCurve(p),
    smoothingMs: 0,
    invert: false,
  };
  switch (kind) {
    case 'pot':
      return {
        kind: 'pot',
        index: (current?.kind === 'pot' ? current.index : freeIndex.pot) as 0 | 1 | 2 | 3 | 4 | 5,
        ...shape,
        smoothingMs: prev ? shape.smoothingMs : SMOOTHING_ON_MS,
      };
    case 'switch':
      return {
        kind: 'switch',
        index: freeIndex.switch as 0 | 1 | 2 | 3 | 4,
        off: prev?.min ?? range.min,
        on: prev?.max ?? range.max,
      };
    case 'lfo':
      return { kind: 'lfo', shape: 'sine', rateHz: 2, ...shape, smoothingMs: 0 };
    case 'tap':
      return { kind: 'tap', ...shape, smoothingMs: 0 };
  }
}

/** Clamp a range end typed by the user to the param's own limits (dB stays at or below 0 when bound). */
export function clampRangeValue(p: ParamDef, v: number): number {
  const r = defaultRange(p);
  const lo = p.min ?? -Infinity;
  const hi = p.unit === 'dB' ? r.max : (p.max ?? Infinity);
  return Math.min(hi, Math.max(lo, v));
}

/** What the canvas chip and the inspector say a param follows ("Knob 2"), or null for constants and wires. */
export function bindingChip(node: GraphNode, paramId: string): string | null {
  const b = node.params[paramId];
  return isSugar(b) ? sugarSourceText(b) : null;
}

/**
 * What a pedal knob (or switch) drives in this patch, in words ("Gain: Amount", "Pot block"), numbered from 0
 * here and shown from 1. Counts sugar bindings and Pot/Switch blocks set to that number.
 */
export function controlUses(
  g: PatchGraph,
  kind: 'pot' | 'switch',
  index: number,
  titleOf: (n: GraphNode) => string,
  paramLabel: (n: GraphNode, paramId: string) => string,
): string[] {
  const out: string[] = [];
  const blockType = kind === 'pot' ? 'control.pot' : 'control.switch';
  for (const n of g.nodes) {
    if (n.type === blockType) {
      const b = n.params.index;
      const num = b?.kind === 'const' ? Number(b.value) : 1;
      if (num === index + 1) out.push(`${titleOf(n)} block`);
    }
    for (const [pid, b] of Object.entries(n.params))
      if (b.kind === kind && b.index === index) out.push(`${titleOf(n)}: ${paramLabel(n, pid)}`);
  }
  return out;
}

/** Does the generated program set a user output (an LED)? `SET USERn|...` is the only way (IS v1.2 p.38). */
export function drivesUserOutputs(asmText: string): boolean {
  return /^\s*set\s+user[01]\b/im.test(asmText);
}
