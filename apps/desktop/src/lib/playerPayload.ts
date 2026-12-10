/**
 * "Send to a client…" (ADR-027): the `PlayerPayload` the client test player is made from. Pure: no stores, no
 * React, so it is unit-tested directly. The page itself is A4's `renderPlayerHtml(payload)`.
 *
 * The program is the CURRENT compile result's image, written with `toolchain.toHex` exactly as Export .hex
 * writes it (`exportFiles(r).hex`), so the client hears the very bytes Steve would flash.
 */
import {
  PLAYER_PAYLOAD_VERSION,
  type ControlState,
  type GraphNode,
  type PatchGraph,
  type PlayerControlLabel,
  type PlayerPayload,
} from '@fxstudio/contracts';
import { asmText, blocks, exportFiles, type CompileResult } from '../services.ts';
import { drivesUserOutputs, pressSwitchIndexes } from './binding.ts';
import type { Recipe } from './recipes.ts';

/** Longest note to the client, in characters (a few paragraphs). */
export const NOTES_MAX = 2000;
/** Longest label beside one control, in characters. */
export const LABEL_MAX = 80;
/** Longest player title, in characters. */
export const TITLE_MAX = 80;

const POTS = 6;
const SWITCHES = 5;

export type PlayerControl = PlayerControlLabel['control'];

/** "Pot 1", "Switch 3", "Tap", "Footswitch": the names the virtual pedal and the recipes use. */
export function controlName(c: PlayerControl): string {
  if (c.kind === 'pot') return `Pot ${c.index + 1}`;
  if (c.kind === 'switch') return `Switch ${c.index + 1}`;
  return c.kind === 'tap' ? 'Tap' : 'Footswitch';
}

/** A stable key per control ("pot-0", "tap"), for React lists and test ids. */
export function controlKey(c: PlayerControl): string {
  return c.kind === 'pot' || c.kind === 'switch' ? `${c.kind}-${c.index}` : c.kind;
}

/** Every control the player shows, in pedal order: pots, switches, tap, footswitch. */
export const ALL_CONTROLS: readonly PlayerControl[] = [
  ...Array.from({ length: POTS }, (_, index) => ({ kind: 'pot' as const, index })),
  ...Array.from({ length: SWITCHES }, (_, index) => ({ kind: 'switch' as const, index })),
  { kind: 'tap' },
  { kind: 'footswitch' },
];

const order = (c: PlayerControl) => ALL_CONTROLS.findIndex((a) => controlKey(a) === controlKey(c));

/** "Pot 1" / "switch 3" / "Footswitch" / "Tap" -> the control, or null. */
export function parseControlName(name: string): PlayerControl | null {
  const s = name.trim().toLowerCase();
  const m = /^(pot|switch)\s*(\d+)$/.exec(s);
  if (m) {
    const index = Number(m[2]) - 1;
    const kind = m[1] as 'pot' | 'switch';
    if (index >= 0 && index < (kind === 'pot' ? POTS : SWITCHES)) return { kind, index };
    return null;
  }
  if (s === 'tap' || s === 'tap tempo') return { kind: 'tap' };
  if (s === 'footswitch' || s === 'bypass' || s === 'whole pedal') return { kind: 'footswitch' };
  return null;
}

/** One line of text: no control characters or line breaks, spaces collapsed, at most `max` characters. */
export function cleanLine(s: string, max: number): string {
  return s
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * The note as plain text: line breaks kept (as \n), other control characters dropped, trimmed, at most
 * NOTES_MAX characters. Never HTML: "<b>" stays the four characters "<b>", the player shows it as text.
 */
export function cleanNotes(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/(?![\n\t])\p{Cc}/gu, '')
    .trim()
    .slice(0, NOTES_MAX)
    .trim();
}

const titleOf = (n: GraphNode) => n.label?.trim() || blocks.get(n.type)?.title || n.type;
const paramLabel = (n: GraphNode, pid: string) =>
  blocks.get(n.type)?.params.find((p) => p.id === pid)?.label ?? pid;
const inputLabel = (n: GraphNode, port: string) =>
  blocks.get(n.type)?.inputs.find((p) => p.id === port)?.label ?? port;

/** What a control block's output feeds: "Tremolo: Depth" for each wire, one hop. */
function consumers(g: PatchGraph, from: GraphNode): string[] {
  const out: string[] = [];
  for (const n of g.nodes) {
    for (const [pid, b] of Object.entries(n.params))
      if (b.kind === 'wire' && b.from.node === from.id) out.push(`${titleOf(n)}: ${paramLabel(n, pid)}`);
  }
  for (const e of g.edges) {
    if (e.from.node !== from.id) continue;
    const to = g.nodes.find((n) => n.id === e.to.node);
    if (to) out.push(`${titleOf(to)}: ${inputLabel(to, e.to.port)}`);
  }
  return out;
}

/** What a Pot/Switch/Tap block does, in words: its own label, else what its wires feed, else its title. */
export function controlBlockUses(g: PatchGraph, n: GraphNode): string[] {
  if (n.label?.trim()) return [n.label.trim()];
  const fed = consumers(g, n);
  return fed.length ? fed : [titleOf(n)];
}

const CONTROL_BLOCK = { pot: 'control.pot', switch: 'control.switch', tap: 'control.tap' } as const;

/**
 * What one control does in this graph, as the Simulator's titles say it ("Phaser: Speed"): settings bound
 * to it, and for a Pot/Switch/Tap block, what its wires feed (or the block's own name if it feeds nothing).
 */
export function controlUsesOf(g: PatchGraph, c: PlayerControl): string[] {
  if (c.kind === 'footswitch') return [];
  const out: string[] = [];
  const blockType = CONTROL_BLOCK[c.kind];
  for (const n of g.nodes) {
    if (n.type === blockType) {
      const b = n.params.index;
      const num = b?.kind === 'const' ? Number(b.value) : 1;
      if (c.kind === 'tap' || num === c.index + 1) out.push(...controlBlockUses(g, n));
    }
    for (const [pid, b] of Object.entries(n.params)) {
      const hit =
        c.kind === 'tap' ? b.kind === 'tap' : b.kind === c.kind && (b as { index: number }).index === c.index;
      if (hit) out.push(`${titleOf(n)}: ${paramLabel(n, pid)}`);
    }
  }
  return [...new Set(out)];
}

/** Does the program use the tap input? A tap binding or Tap block, or code that reads the tap tempo. */
export function usesTap(g: PatchGraph, asm: string): boolean {
  if (controlUsesOf(g, { kind: 'tap' }).length > 0) return true;
  return /\btaptempo\b/i.test(asm);
}

const FOOTSWITCH_LABEL = 'Effect on/off';
const TAP_LABEL = 'Tap tempo';

const label = (control: PlayerControl, text: string): PlayerControlLabel => ({
  control,
  label: cleanLine(text, LABEL_MAX),
});

/** Labels from the graph: each used pot and switch, tap if used, and the footswitch. */
export function graphControlLabels(g: PatchGraph, asm: string): PlayerControlLabel[] {
  const out: PlayerControlLabel[] = [];
  for (const c of ALL_CONTROLS) {
    if (c.kind === 'footswitch') out.push(label(c, FOOTSWITCH_LABEL));
    else if (c.kind === 'tap') {
      if (!usesTap(g, asm)) continue;
      const uses = controlUsesOf(g, c);
      out.push(label(c, uses.length ? `${TAP_LABEL}: ${uses.join(', ')}` : TAP_LABEL));
    } else {
      const uses = controlUsesOf(g, c);
      if (uses.length) out.push(label(c, uses.join(', ')));
    }
  }
  return out;
}

/**
 * Labels for an example pedal: its "What the controls do" list (content/recipes/index.json), in pedal order.
 * The footswitch and (if the program uses it) tap get the graph's label when the recipe doesn't name them.
 */
export function recipeControlLabels(r: Recipe, g: PatchGraph, asm: string): PlayerControlLabel[] {
  const byKey = new Map<string, PlayerControlLabel>();
  for (const rc of r.controls) {
    const c = parseControlName(rc.control);
    if (c && rc.does.trim()) byKey.set(controlKey(c), label(c, rc.does));
  }
  for (const l of graphControlLabels(g, asm))
    if ((l.control.kind === 'tap' || l.control.kind === 'footswitch') && !byKey.has(controlKey(l.control)))
      byKey.set(controlKey(l.control), l);
  return [...byKey.values()].sort((a, b) => order(a.control) - order(b.control));
}

/** The labels the dialog starts with: the recipe's list for an example pedal, else derived from the graph. */
export function defaultControlLabels(
  g: PatchGraph,
  compiled: CompileResult,
  recipe?: Recipe,
): PlayerControlLabel[] {
  const asm = asmText(compiled.asm);
  return recipe ? recipeControlLabels(recipe, g, asm) : graphControlLabels(g, asm);
}

/** Can this compile result be sent? null if yes, else the reason in plain words. */
export function whyCantSend(compiled: CompileResult): string | null {
  if (!compiled.image)
    return "Fix the problems in your patch first: it can't be turned into a chip program yet.";
  if (!compiled.sim.ok)
    return "The player can't play this patch: it uses a chip instruction the simulator doesn't know yet.";
  return null;
}

export interface PlayerPayloadInput {
  /** The canvas graph that `compiled` was built from. */
  graph: PatchGraph;
  compiled: CompileResult;
  /** The virtual pedal's controls right now. */
  controls: ControlState;
  title: string;
  notes: string;
  /** The (possibly edited) labels. Empty labels are dropped, so that control shows as unused. */
  labels: readonly PlayerControlLabel[];
  now?: Date;
}

/** The payload for the client test player, or null if the patch has no program to send. */
export function buildPlayerPayload(i: PlayerPayloadInput): PlayerPayload | null {
  const files = exportFiles(i.compiled);
  if (!files || !i.compiled.image) return null;
  const seen = new Set<string>();
  const controls: PlayerControlLabel[] = [];
  for (const l of [...i.labels].sort((a, b) => order(a.control) - order(b.control))) {
    const text = cleanLine(l.label, LABEL_MAX);
    const key = controlKey(l.control);
    if (!text || seen.has(key) || order(l.control) < 0) continue;
    seen.add(key);
    controls.push({ control: { ...l.control }, label: text });
  }
  // Switches a toggle-mode Switch block reads are press buttons in the player (ADR-029). They start up, so the
  // program's toggles start off, as on a pedal that was just switched on.
  const press = pressSwitchIndexes(i.graph);
  const switches = i.controls.switches.map((on, k) => on && !press.includes(k)) as ControlState['switches'];
  return {
    playerVersion: PLAYER_PAYLOAD_VERSION,
    title: cleanLine(i.title, TITLE_MAX) || cleanLine(i.graph.globals.programName, TITLE_MAX) || 'My pedal',
    notes: cleanNotes(i.notes),
    exportedAt: (i.now ?? new Date()).toISOString(),
    sampleRate: i.graph.globals.sampleRate,
    programHex: files.hex,
    digest: i.compiled.image.digest,
    initialControls: {
      pots: [...i.controls.pots] as ControlState['pots'],
      switches,
      tap: false,
      enabled: i.controls.enabled,
    },
    controls,
    usesLeds: drivesUserOutputs(asmText(i.compiled.asm)),
    ...(press.length ? { pressSwitches: press } : {}),
  };
}

/**
 * The saved file's name without ".html": "<patch name> - test player", safe on Windows and macOS (the same
 * rules as the desktop shell's save dialog: no `<>:"/\|?*` or control characters, no leading/trailing dots).
 */
export function playerFileBase(title: string): string {
  const name =
    cleanLine(title, TITLE_MAX)
      .replace(/[<>:"/\\|?*]+/g, '')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .replace(/\s+/g, ' ') || 'My pedal';
  return `${name} - test player`;
}
