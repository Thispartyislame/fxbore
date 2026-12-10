/**
 * The universal parameter binding UI's model (brief §4.2). Pure functions over the contract `ParamBinding`.
 *
 * pot/switch/tap/lfo bindings are sugar (ADR-011, ADR-013): lowering expands each into a hidden control block.
 * Their `index` is 0-based in the file; users always see it 1-based ("Pot 1" is `index: 0`).
 */
import type { BindingShape, Curve, GraphNode, ParamBinding, ParamDef, PatchGraph } from '@fxstudio/contracts';
import { boundRange, choiceCount, isDbLevel, TAP_LONGEST_MIN_MS } from '@fxstudio/blocks';
import { formatValue } from './format.ts';

export type SourceKind = 'const' | 'pot' | 'switch' | 'lfo' | 'tap';
export type Sugar = Extract<ParamBinding, { kind: 'pot' | 'switch' | 'lfo' | 'tap' }>;

export const KNOB_COUNT = 6;
export const SWITCH_COUNT = 5;

/** Names for the "Controlled by" menu, in the order shown. */
export const SOURCE_LABELS: Record<SourceKind, string> = {
  const: 'Fixed value',
  pot: 'A pot',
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

/**
 * Every param marked `bindable` can follow a control: numbers, and since ADR-019 choices (enum, bool) too.
 * Structural params (`bindable: false`) stay fixed.
 */
export function isBindable(p: ParamDef): boolean {
  return p.bindable;
}

/** A choice setting (enum or bool): a control picks one of its options instead of moving a number. */
export function isChoice(p: ParamDef): boolean {
  return choiceCount(p) > 0;
}

/**
 * The sources a setting can follow. A choice offers a pot or a switch only (ADR-019). A frequency in Hz offers
 * tap tempo only when it is a speed: tap makes one cycle per tap (ADR-023), at most one per shortest tap gap
 * (20 Hz), so a filter's cutoff, which reaches far above that, would sit at its lowest setting.
 */
export function sourcesFor(p: ParamDef): SourceKind[] {
  if (isChoice(p)) return ['const', 'pot', 'switch'];
  return tapsExactly(p) && p.unit === 'Hz' && (p.max ?? Infinity) > TAP_FASTEST_HZ
    ? ['const', 'pot', 'switch', 'lfo']
    : ['const', 'pot', 'switch', 'lfo', 'tap'];
}

/** The fastest a speed on tap tempo goes: one cycle per shortest tap gap. */
export const TAP_FASTEST_HZ = 1000 / TAP_LONGEST_MIN_MS;

/**
 * A time (ms) or a speed (Hz) on tap tempo follows the taps exactly (ADR-023): lowering ignores curve and
 * reverse for it, so the editor doesn't offer them.
 */
export function tapsExactly(p: ParamDef): boolean {
  return p.unit === 'ms' || p.unit === 'Hz';
}

/** A choice's options in order, with their stored values. A bool is Off (false), On (true). */
export function choiceOptions(p: ParamDef): { value: string | boolean; label: string }[] {
  if (p.kind === 'bool')
    return [
      { value: false, label: 'Off' },
      { value: true, label: 'On' },
    ];
  return (p.options ?? []).map((o) => ({ value: o.value, label: o.label }));
}

/** Option label without its explanation in brackets: "Low-pass (keeps the lows)" -> "Low-pass". */
export function shortOptionLabel(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, '') || label;
}

/** The option index of a stored choice value (enum value or bool); 0 if it isn't one of the options. */
export function choiceIndex(p: ParamDef, v: unknown): number {
  const i = choiceOptions(p).findIndex((o) => o.value === v);
  return Math.max(0, i);
}

const ZONE_NAMES: Record<number, string[]> = {
  2: ['left half', 'right half'],
  3: ['left third', 'middle third', 'right third'],
  4: ['first quarter', 'second quarter', 'third quarter', 'last quarter'],
};

/**
 * How a pot's travel is split among a choice's options, left (pot down) to right (pot up): N equal zones
 * (emitZones in @fxstudio/blocks), in reverse order when the binding is reversed.
 */
export function potZones(p: ParamDef, invert: boolean): { where: string; label: string }[] {
  const opts = choiceOptions(p).map((o) => shortOptionLabel(o.label));
  const n = opts.length;
  const names = ZONE_NAMES[n] ?? opts.map((_, i) => `part ${i + 1} of ${n}`);
  const order = invert ? [...opts].reverse() : opts;
  return order.map((label, i) => ({ where: names[i]!, label }));
}

/** One plain sentence: "Pot 2: left third 2 stages, middle third 4 stages, right third 6 stages." */
export function potZonesText(p: ParamDef, b: { index: number; invert: boolean }): string {
  const zones = potZones(p, b.invert).map((z) => `${z.where} ${z.label}`);
  return `Pot ${b.index + 1}: ${zones.join(', ')}.`;
}

export function isSugar(b: ParamBinding | undefined): b is Sugar {
  return !!b && (b.kind === 'pot' || b.kind === 'switch' || b.kind === 'lfo' || b.kind === 'tap');
}

/** "Pot 2", "Switch 1", "LFO 2 Hz", "Tap tempo": what a sugar binding follows, numbered from 1. */
export function sugarSourceText(b: Sugar): string {
  switch (b.kind) {
    case 'pot':
      return `Pot ${b.index + 1}`;
    case 'switch':
      return `Switch ${b.index + 1}`;
    case 'lfo':
      return `LFO ${formatValue(b.rateHz, 'Hz')}`;
    case 'tap':
      return 'Tap tempo';
  }
}

/**
 * The range a new binding starts with, from the block library (`boundRange`, ADR-019): the whole param range,
 * except a level that can only turn the sound down stops at 0 dB (no library block has one since Gain boosts too). Boosts (Drive, Makeup,
 * Sensitivity, Shelf Boost/Cut) keep their range above 0 dB. A choice runs from option 0 to the last option.
 */
export function defaultRange(type: string, p: ParamDef): { min: number; max: number } {
  return boundRange(type, p);
}

/** Does a bound `p` stop short of its own top (a cut-only dB level)? Then the editor says why. */
export function isCappedWhenBound(type: string, p: ParamDef): boolean {
  return p.kind === 'number' && p.max !== undefined && boundRange(type, p).max < p.max;
}

/**
 * Volume and frequency feel even on a "slow start" curve; everything else starts linear. A boost set in dB
 * (Drive, Makeup, ...) already moves evenly in dB, and a choice is split into equal zones: both are linear.
 */
export function defaultCurve(p: ParamDef, type = ''): Curve {
  if (isChoice(p) || isDbLevel(type, p)) return 'linear';
  return p.unit === 'dB' || p.taper === 'log' ? 'log' : 'linear';
}

/** The shape fields of a binding, if it has them. */
export function shapeOf(b: ParamBinding | undefined): BindingShape | undefined {
  if (!b || b.kind === 'const' || b.kind === 'switch') return undefined;
  return { min: b.min, max: b.max, curve: b.curve, smoothingMs: b.smoothingMs, invert: b.invert };
}

/**
 * Lowest pot (or switch) number nothing in the graph uses yet, else the first one. Counts sugar bindings and
 * Pot/Switch blocks (whose `index` param is 1-based), as `controlUses` does.
 */
export function firstFreeIndex(
  g: PatchGraph,
  kind: 'pot' | 'switch',
  except?: { node: string; param: string },
) {
  const used = new Set<number>();
  const blockType = kind === 'pot' ? 'control.pot' : 'control.switch';
  for (const n of g.nodes) {
    if (n.type === blockType) {
      const b = n.params.index;
      used.add((b?.kind === 'const' ? Number(b.value) : 1) - 1);
    }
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
 * A binding of `kind` for param `p` of a block of `type`, keeping what still makes sense from the current one
 * (range, curve, invert). `constValue` is the fixed value to fall back to when switching back to "Fixed value"
 * (a number, or a choice's option value).
 *
 * Choices (ADR-019): a pot always spans every option (zones), straight and unsmoothed, so turning it never
 * glides through the options in between; a switch starts with option 0 when off and option 1 when on.
 */
export function makeBinding(
  kind: SourceKind,
  p: ParamDef,
  current: ParamBinding | undefined,
  constValue: number | string | boolean,
  freeIndex: { pot: number; switch: number },
  type = '',
): ParamBinding {
  if (kind === 'const') return { kind: 'const', value: constValue };
  const range = defaultRange(type, p);
  const prev = shapeOf(current);
  if (isChoice(p)) {
    const shape: BindingShape = {
      min: range.min,
      max: range.max,
      curve: 'linear',
      smoothingMs: 0,
      invert: prev?.invert ?? false,
    };
    switch (kind) {
      case 'pot':
        return {
          kind: 'pot',
          index: (current?.kind === 'pot' ? current.index : freeIndex.pot) as 0 | 1 | 2 | 3 | 4 | 5,
          ...shape,
        };
      case 'switch':
        return { kind: 'switch', index: freeIndex.switch as 0 | 1 | 2 | 3 | 4, off: 0, on: 1 };
      case 'lfo':
        return { kind: 'lfo', shape: 'sine', rateHz: 2, ...shape };
      case 'tap':
        return { kind: 'tap', ...shape };
    }
  }
  const shape: BindingShape = prev ?? {
    min: range.min,
    max: range.max,
    curve: defaultCurve(p, type),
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
      // A time on tap (ADR-023) is clamped below at the setting's own minimum, not at the pot range's.
      return {
        kind: 'tap',
        ...shape,
        ...(p.unit === 'ms' ? { min: p.min ?? 0 } : {}),
        smoothingMs: 0,
      };
  }
}

/**
 * Clamp a range end typed by the user to what a bound `p` can reach: its own limits, except a cut-only dB level
 * stays at or below 0 dB (`boundRange`). Boosts keep their full range. A choice clamps to a whole option index.
 */
export function clampRangeValue(p: ParamDef, v: number, type = ''): number {
  const r = defaultRange(type, p);
  if (isChoice(p)) return Math.min(r.max, Math.max(r.min, Math.round(v)));
  const lo = p.min ?? -Infinity;
  const hi = p.unit === 'dB' ? r.max : (p.max ?? Infinity);
  return Math.min(hi, Math.max(lo, v));
}

/** What the canvas chip and the inspector say a param follows ("Pot 2"), or null for constants and wires. */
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

/** The 0-based switch a Switch block reads (its `index` param is the user number 1..5), or null. */
function switchBlockIndex(n: GraphNode): number | null {
  const b = n.params.index;
  const num = b === undefined ? 1 : b.kind === 'const' ? Number(b.value) : NaN;
  return Number.isInteger(num) && num >= 1 && num <= SWITCH_COUNT ? num - 1 : null;
}

/** Is this a Switch block in toggle mode? It flips its state on each press (SWnPE, IS p.42; ADR-029). */
function isToggleSwitchBlock(n: GraphNode): boolean {
  if (n.type !== 'control.switch') return false;
  const m = n.params.mode;
  return m?.kind === 'const' && m.value === 'toggle';
}

/**
 * Switches (0-based, ascending) that a Switch block in toggle mode reads (ADR-029). The program flips on each
 * press, so the virtual pedal shows these as press buttons (down only while held), not on/off latches.
 */
export function pressSwitchIndexes(g: PatchGraph): number[] {
  const out = new Set<number>();
  for (const n of g.nodes) {
    if (!isToggleSwitchBlock(n)) continue;
    const i = switchBlockIndex(n);
    if (i !== null) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Who reads switch `index` (0-based), split by how: `toggle` are Switch blocks in toggle mode (they flip on
 * each press); `level` are switch bindings and momentary Switch blocks (they follow the switch while it is
 * down). Names as `controlUses` gives them ("Mixer: Mix", "Switch block"); `blockName` may name a Switch block
 * by what it feeds instead.
 */
export function switchReaders(
  g: PatchGraph,
  index: number,
  titleOf: (n: GraphNode) => string,
  paramLabel: (n: GraphNode, paramId: string) => string,
  blockName: (n: GraphNode) => string[] = (n) => [`${titleOf(n)} block`],
): { toggle: string[]; level: string[] } {
  const toggle: string[] = [];
  const level: string[] = [];
  for (const n of g.nodes) {
    if (n.type === 'control.switch' && switchBlockIndex(n) === index)
      (isToggleSwitchBlock(n) ? toggle : level).push(...blockName(n));
    for (const [pid, b] of Object.entries(n.params))
      if (b.kind === 'switch' && b.index === index) level.push(`${titleOf(n)}: ${paramLabel(n, pid)}`);
  }
  return { toggle: [...new Set(toggle)], level: [...new Set(level)] };
}

/**
 * The virtual pedal's words for a press switch (ADR-029), for someone who has never seen a pedal: what each
 * press does and, when other parts read the same switch as a level, that they only hear it while it is held.
 */
export function pressSwitchTitle(index: number, r: { toggle: string[]; level: string[] }): string {
  const n = index + 1;
  const what = r.toggle.length ? r.toggle.join(', ') : 'its effect';
  let t = `Switch ${n} is a press button: each press turns ${what} on or off, like stepping on a footswitch.`;
  if (r.level.length) {
    const one = r.level.length === 1;
    t += ` ${r.level.join(', ')} also read${one ? 's' : ''} Switch ${n}, but only hear${one ? 's' : ''} it as on while you hold the button down.`;
  }
  return t;
}
