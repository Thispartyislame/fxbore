import type {
  BlockDef,
  Diagnostic,
  GraphNode,
  ParamBinding,
  ParamDef,
  PatchGraph,
  PortDef,
  PortRef,
} from '@fxstudio/contracts';
import { paramPort, portsOf } from './ports.ts';
import {
  BlockTitle,
  blockTitle,
  cmp,
  dependencyPairs,
  isDelayElement,
  PORT_TYPE_WORDS,
  type BlockDefs,
} from './defs.ts';

/**
 * Wire and graph validation. `message` is written for a beginner, `detail` for an expert (CONTRACTS.md).
 */

const LESSON_WIRES = 'u1-l1-signal-path';
const LESSON_FEEDBACK = 'u2-l2-delay';

function err(code: string, message: string, detail: string, extra: Partial<Diagnostic> = {}): Diagnostic {
  return { severity: 'error', code, message, detail, ...extra };
}

function portLabel(p: PortDef): string {
  return `'${p.label}'`;
}

/** What a non-wire binding follows, in the words of the pedal panel (Pot 1..6 and footswitches numbered from 1). */
function bindingWords(b: ParamBinding): string | undefined {
  switch (b.kind) {
    case 'pot':
      return `Pot ${b.index + 1}`;
    case 'switch':
      return `footswitch ${b.index + 1}`;
    case 'tap':
      return 'the tap tempo';
    case 'lfo':
      return 'a wobble (LFO)';
    default:
      return undefined;
  }
}

/** A bindable number param that could take this signal instead of a port (for helpful suggestions). */
function suggestParam(def: BlockDef): string | undefined {
  const p = def.params.find((x) => x.bindable && x.kind === 'number');
  return p ? `'${p.label}'` : undefined;
}

/**
 * Checks whether a wire from `from` (an output port) to `to` (an input port) may be added to `g`.
 * Returns the first problem found, or null if the wire is fine.
 */
export function validateEdge(g: PatchGraph, from: PortRef, to: PortRef, defs: BlockDefs): Diagnostic | null {
  const fromNode = g.nodes.find((n) => n.id === from.node);
  const toNode = g.nodes.find((n) => n.id === to.node);
  for (const [ref, node] of [
    [from, fromNode],
    [to, toNode],
  ] as const) {
    if (!node) {
      return err(
        'WIRE_UNKNOWN_NODE',
        "That wire points at a block that isn't on the canvas any more.",
        `Node "${ref.node}" does not exist in patch "${g.id}".`,
        { nodeId: ref.node },
      );
    }
  }
  const fromDef = defs.get(fromNode!.type);
  const toDef = defs.get(toNode!.type);
  for (const [node, def] of [
    [fromNode!, fromDef],
    [toNode!, toDef],
  ] as const) {
    if (!def) {
      return err(
        'WIRE_UNKNOWN_BLOCK',
        "This block type isn't installed in this version of the app, so it can't be wired.",
        `Block type "${node.type}" (node "${node.id}") is not in the block library.`,
        { nodeId: node.id },
      );
    }
  }

  if (from.node === to.node) {
    return err(
      'WIRE_SELF_LOOP',
      "A block can't be wired into itself. That would make a loop with no way out.",
      `Self-loop ${from.node}.${from.port} -> ${to.node}.${to.port}. Feedback must go through a delay element.`,
      { nodeId: to.node, lessonRef: LESSON_FEEDBACK },
    );
  }

  const outPort = fromDef!.outputs.find((p) => p.id === from.port);
  const toInputs = portsOf(toNode, toDef!).inputs;
  const inPort = toInputs.find((p) => p.id === to.port);
  if (!outPort) {
    const reversed = fromDef!.inputs.some((p) => p.id === from.port);
    return err(
      'WIRE_UNKNOWN_PORT',
      reversed
        ? `Wires start at an output (right side) and end at an input (left side). Try dragging from ${blockTitle(g, defs, to.node)}'s output instead.`
        : `${BlockTitle(g, defs, from.node)} has no output called "${from.port}".`,
      `Port "${from.port}" is not an output of ${fromNode!.type}. Outputs: ${fromDef!.outputs.map((p) => p.id).join(', ') || '(none)'}.`,
      { nodeId: from.node },
    );
  }
  if (!inPort) {
    const reversed = toDef!.outputs.some((p) => p.id === to.port);
    return err(
      'WIRE_UNKNOWN_PORT',
      reversed
        ? 'Wires have to end at an input (left side of a block). That spot is an output.'
        : `${BlockTitle(g, defs, to.node)} has no input called "${to.port}".`,
      `Port "${to.port}" is not an input of ${toNode!.type}. Inputs: ${toInputs.map((p) => p.id).join(', ') || '(none)'}.`,
      { nodeId: to.node },
    );
  }

  // A logic signal is 0 or 1, which is a valid control value, so logic may drive control inputs.
  const compatible = outPort.type === inPort.type || (outPort.type === 'logic' && inPort.type === 'control');
  if (!compatible) {
    const fromWord = PORT_TYPE_WORDS[outPort.type];
    const toWord = PORT_TYPE_WORDS[inPort.type];
    const article = (w: string) => (/^[aeiou]/.test(w) ? 'an' : 'a');
    let hint = '';
    if (outPort.type === 'control' && inPort.type === 'audio') {
      const p = suggestParam(toDef!);
      hint = p
        ? ` Try the ${toDef!.title} block's ${p} input instead.`
        : ' Control signals move settings; they are not sound.';
    } else if (outPort.type === 'audio') {
      hint =
        ' Sound signals belong in sound inputs. To control a setting with the sound, use an envelope follower.';
    }
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    return err(
      'WIRE_TYPE_MISMATCH',
      `${cap(article(fromWord))} ${fromWord} signal can't plug into ${article(toWord)} ${toWord} input.${hint}`,
      `Port type mismatch: ${fromNode!.type}.${outPort.id} is '${outPort.type}', ${toNode!.type}.${inPort.id} is '${inPort.type}'.`,
      { nodeId: to.node, lessonRef: LESSON_WIRES },
    );
  }

  const edgeTaken = g.edges.find((e) => e.to.node === to.node && e.to.port === to.port);
  const bound = paramPort(toDef!, to.port) ? toNode!.params[to.port] : undefined;
  const taken: { from?: PortRef; what: string } | undefined = edgeTaken
    ? { from: edgeTaken.from, what: `edge "${edgeTaken.id}"` }
    : bound && bound.kind !== 'const'
      ? { from: bound.kind === 'wire' ? bound.from : undefined, what: `a '${bound.kind}' binding` }
      : undefined;
  if (taken) {
    const same = taken.from?.node === from.node && taken.from?.port === from.port;
    const src = taken.from ? `${taken.from.node}.${taken.from.port}` : 'a control';
    // A pot/switch/tap/LFO binding draws no wire (only a chip on the block), so say what it follows.
    const follows = bound && !edgeTaken ? bindingWords(bound) : undefined;
    const fromNodeId = taken.from?.node;
    const fromWho =
      fromNodeId !== undefined && g.nodes.some((n) => n.id === fromNodeId)
        ? ` from ${blockTitle(g, defs, fromNodeId)}`
        : '';
    return err(
      same ? 'WIRE_DUPLICATE' : 'WIRE_INPUT_TAKEN',
      same
        ? 'Those two are already wired together.'
        : follows
          ? `The ${portLabel(inPort)} setting already follows ${follows}. A setting can follow only one thing: set it back to a fixed value first, then connect the wire.`
          : `The ${portLabel(inPort)} input already has a wire${fromWho}. Each input takes one wire; to combine two signals, use a Mixer block.`,
      `Input ${to.node}.${to.port} is already driven by ${src} (${taken.what}).`,
      { nodeId: to.node, lessonRef: LESSON_WIRES },
    );
  }

  if (
    !isDelayElement(fromDef) &&
    !isDelayElement(toDef) &&
    reachesWithoutDelay(g, defs, to.node, from.node)
  ) {
    return err(
      'WIRE_CYCLE',
      'This wire would make the signal go round in a circle forever with no delay in between. Feedback loops need a Delay block inside them.',
      `Adding ${from.node}.${from.port} -> ${to.node}.${to.port} closes a cycle with no delay element (a block with breaksCycles), so there is no valid evaluation order.`,
      { nodeId: to.node, lessonRef: LESSON_FEEDBACK },
    );
  }

  return null;
}

/** Is there a path start -> goal through edges/wire-bindings that passes no delay element? */
function reachesWithoutDelay(g: PatchGraph, defs: BlockDefs, start: string, goal: string): boolean {
  const types = new Map(g.nodes.map((n) => [n.id, n.type]));
  const adj = new Map<string, string[]>();
  for (const [a, b] of dependencyPairs(g)) {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push(b);
  }
  const seen = new Set<string>([start]);
  const stack = [start];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === goal) return true;
    if (cur !== start && isDelayElement(defs.get(types.get(cur) ?? ''))) continue;
    for (const nxt of adj.get(cur) ?? []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        stack.push(nxt);
      }
    }
  }
  return false;
}

/**
 * Finds the nodes that sit on a cycle with no delay element. Deterministic: returns sorted node ids.
 * Exported for lowering.
 */
export function delayFreeCycleNodes(g: PatchGraph, defs: BlockDefs): string[] {
  const ids = g.nodes.map((n) => n.id);
  const typeOf = new Map(g.nodes.map((n) => [n.id, n.type]));
  const keep = new Set(ids.filter((id) => !isDelayElement(defs.get(typeOf.get(id) ?? ''))));
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const id of keep) {
    indeg.set(id, 0);
    out.set(id, []);
  }
  for (const [a, b] of dependencyPairs(g)) {
    if (!keep.has(a) || !keep.has(b)) continue;
    out.get(a)!.push(b);
    indeg.set(b, indeg.get(b)! + 1);
  }
  // Kahn forward, then the same on the reverse graph, leaves only nodes that are on cycles.
  const removeAcyclic = (deg: Map<string, number>, next: Map<string, string[]>, alive: Set<string>): void => {
    const queue = [...alive].filter((id) => deg.get(id) === 0);
    while (queue.length) {
      const id = queue.pop()!;
      alive.delete(id);
      for (const n of next.get(id) ?? []) {
        if (!alive.has(n)) continue;
        deg.set(n, deg.get(n)! - 1);
        if (deg.get(n) === 0) queue.push(n);
      }
    }
  };
  const alive = new Set(keep);
  removeAcyclic(indeg, out, alive);
  const rin = new Map<string, string[]>();
  const outdeg = new Map<string, number>();
  for (const id of alive) {
    rin.set(id, []);
    outdeg.set(id, 0);
  }
  for (const [a, b] of dependencyPairs(g)) {
    if (!alive.has(a) || !alive.has(b)) continue;
    rin.get(b)!.push(a);
    outdeg.set(a, outdeg.get(a)! + 1);
  }
  removeAcyclic(outdeg, rin, alive);
  return [...alive].sort(cmp);
}

/**
 * Index params (pot number, switch number): a whole-number `step` and no unit. A fraction here would name a
 * control that doesn't exist (e.g. POT3.27), so validation rejects it and lowering refuses the graph. Params
 * with a unit (ms, %) use `step` only as slider granularity; fractions are fine there.
 */
export function isWholeNumberParam(p: ParamDef): boolean {
  return p.kind === 'number' && p.unit === 'none' && p.step !== undefined && Number.isInteger(p.step);
}

function validateParams(node: GraphNode, def: BlockDef, g: PatchGraph, defs: BlockDefs): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const key of Object.keys(node.params).sort(cmp)) {
    const b = node.params[key]!;
    const p = def.params.find((x) => x.id === key);
    const where = { nodeId: node.id, paramId: key };
    if (!p) {
      out.push({
        severity: 'warning',
        code: 'PARAM_UNKNOWN',
        message: `${BlockTitle(g, defs, node.id)} has a leftover setting called "${key}" that it doesn't use. It will be ignored.`,
        detail: `Param "${key}" is not defined by ${def.type} v${def.version}.`,
        ...where,
      });
      continue;
    }
    if (b.kind !== 'const' && !p.bindable) {
      out.push(
        err(
          'PARAM_NOT_BINDABLE',
          `The ${p.label} setting has to stay fixed; it can't follow a pot or another block.`,
          `Param ${def.type}.${p.id} is structural (bindable: false) but has a '${b.kind}' binding.`,
          where,
        ),
      );
      continue;
    }
    if (b.kind === 'const') {
      const expected = p.kind === 'number' ? 'number' : p.kind === 'bool' ? 'boolean' : 'string';
      if (typeof b.value !== expected) {
        out.push(
          err(
            'PARAM_BAD_VALUE',
            `The ${p.label} setting has the wrong kind of value.`,
            `Param ${def.type}.${p.id} expects a ${expected}, got ${JSON.stringify(b.value)}.`,
            where,
          ),
        );
      } else if (typeof b.value === 'number' && !Number.isFinite(b.value)) {
        out.push(
          err('PARAM_BAD_VALUE', `The ${p.label} setting isn't a real number.`, `Value ${b.value}.`, where),
        );
      } else if (typeof b.value === 'number' && isWholeNumberParam(p) && !Number.isInteger(b.value)) {
        const lo = p.min ?? 0;
        out.push(
          err(
            'PARAM_NOT_WHOLE_NUMBER',
            `${p.label} has to be a whole number (like ${lo}, ${lo + 1} or ${lo + 2}), but it is set to ${b.value}. Pick one of the numbered choices.`,
            `Param ${def.type}.${p.id} is an index (step ${p.step}, unit 'none'); got non-integer ${b.value}. Lowering refuses the graph.`,
            where,
          ),
        );
      } else if (
        typeof b.value === 'number' &&
        ((p.min !== undefined && b.value < p.min) || (p.max !== undefined && b.value > p.max))
      ) {
        out.push({
          severity: 'warning',
          code: 'PARAM_OUT_OF_RANGE',
          message: `${p.label} is set to ${b.value}${p.unit === 'none' ? '' : ` ${p.unit}`}, outside its normal range (${p.min} to ${p.max}). It will be clamped.`,
          detail: `Param ${def.type}.${p.id} = ${b.value}, range [${p.min}, ${p.max}].`,
          ...where,
        });
      } else if (p.kind === 'enum' && !p.options?.some((o) => o.value === b.value)) {
        out.push(
          err(
            'PARAM_BAD_VALUE',
            `${p.label} is set to an option that doesn't exist.`,
            `Param ${def.type}.${p.id} = ${JSON.stringify(b.value)}; options: ${(p.options ?? []).map((o) => o.value).join(', ')}.`,
            where,
          ),
        );
      }
    }
    if (b.kind === 'pot' || b.kind === 'switch') {
      const count = b.kind === 'pot' ? 6 : 5; // DS_V1 p.1: 6 pots, 5 user switches
      const idx: number = b.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= count) {
        const [what, whats] = b.kind === 'pot' ? ['Pot', 'Pots'] : ['footswitch', 'footswitches'];
        out.push(
          err(
            'PARAM_NOT_WHOLE_NUMBER',
            `${p.label} follows ${what} number ${idx + 1}, but the pedal only has ${whats} 1 to ${count}. Pick one of those.`,
            `'${b.kind}' binding on ${def.type}.${p.id} has index ${idx}; expected an integer 0..${count - 1}. Lowering refuses the graph.`,
            where,
          ),
        );
      }
    }
    if (b.kind === 'wire') {
      const src = g.nodes.find((n) => n.id === b.from.node);
      const srcDef = src && defs.get(src.type);
      const port = srcDef?.outputs.find((o) => o.id === b.from.port);
      if (!port) {
        out.push(
          err(
            'PARAM_WIRE_BROKEN',
            `${p.label} is linked to a block output that no longer exists.`,
            `Wire binding source ${b.from.node}.${b.from.port} not found.`,
            where,
          ),
        );
      } else if (b.from.node === node.id) {
        out.push(
          err(
            'WIRE_SELF_LOOP',
            "A block can't be wired into itself. That would make a loop with no way out.",
            `Param ${node.id}.${key} is wired from its own output ${b.from.port}.`,
            where,
          ),
        );
      } else if (port.type === 'audio') {
        out.push(
          err(
            'WIRE_TYPE_MISMATCH',
            `${p.label} needs a control signal, but it's linked to a sound signal.`,
            `Wire binding ${b.from.node}.${b.from.port} is 'audio'; params accept 'control' or 'logic'.`,
            where,
          ),
        );
      }
    }
  }
  return out;
}

/** Whole-graph check. Returns every problem found, in a deterministic order. */
export function validateGraph(g: PatchGraph, defs: BlockDefs): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const nodes = [...g.nodes].sort((a, b) => cmp(a.id, b.id));
  for (const n of nodes) {
    if (seen.has(n.id)) {
      out.push(
        err(
          'NODE_DUPLICATE_ID',
          'Two blocks share the same name inside the file. The project may be damaged.',
          `Duplicate node id "${n.id}".`,
          { nodeId: n.id },
        ),
      );
    }
    seen.add(n.id);
    const def = defs.get(n.type);
    if (!def) {
      out.push(
        err(
          'BLOCK_UNKNOWN',
          "This block type isn't installed in this version of the app.",
          `Unknown block type "${n.type}" on node "${n.id}".`,
          { nodeId: n.id },
        ),
      );
      continue;
    }
    if (n.typeVersion > def.version) {
      out.push({
        severity: 'warning',
        code: 'BLOCK_NEWER_VERSION',
        message: `${BlockTitle(g, defs, n.id)} was made with a newer version of the app and may not sound the same here.`,
        detail: `Node typeVersion ${n.typeVersion} > installed ${def.type} v${def.version}.`,
        nodeId: n.id,
      });
    }
    // Check what lowering will use: an older node's params after its block's migrate hook.
    const params =
      def.migrate && typeof n.typeVersion === 'number' && n.typeVersion < def.version
        ? def.migrate(n.params, n.typeVersion)
        : n.params;
    out.push(...validateParams({ ...n, params }, def, g, defs));
  }

  // Edges: check each one against the graph without it.
  const edges = [...g.edges].sort((a, b) => cmp(a.id, b.id));
  const edgeIds = new Set<string>();
  for (const e of edges) {
    if (edgeIds.has(e.id)) {
      out.push(
        err(
          'EDGE_DUPLICATE_ID',
          'Two wires share the same name inside the file.',
          `Duplicate edge id "${e.id}".`,
        ),
      );
    }
    edgeIds.add(e.id);
    const rest: PatchGraph = { ...g, edges: g.edges.filter((x) => x !== e) };
    const d = validateEdge(rest, e.from, e.to, defs);
    // Cycles are reported once for the whole graph below.
    if (d && d.code !== 'WIRE_CYCLE') out.push(d);
  }

  const cyc = delayFreeCycleNodes(g, defs);
  if (cyc.length > 0) {
    out.push(
      err(
        'GRAPH_CYCLE',
        'Some blocks are wired in a circle with no delay in between, so the signal would loop forever. Add a Delay block to the loop or remove a wire.',
        `Delay-free cycle through nodes: ${cyc.join(', ')}.`,
        { nodeId: cyc[0], lessonRef: LESSON_FEEDBACK },
      ),
    );
  }

  if (!g.nodes.some((n) => n.type === 'io.output')) {
    out.push({
      severity: 'warning',
      code: 'GRAPH_NO_OUTPUT',
      message:
        "There's no Output block yet, so you won't hear anything. Drag one in and wire your sound to it.",
      detail: 'No node of type io.output; generated program writes no output registers.',
      lessonRef: LESSON_WIRES,
    });
  }
  return out;
}
