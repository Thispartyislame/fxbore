/** FAKE edge validator matching the `validateEdge` signature from @fxstudio/graph (A2). */
import type { BlockDef, BlockType, Diagnostic, PatchGraph, PortRef, PortType } from '@fxstudio/contracts';

const kindWords: Record<PortType, string> = {
  audio: 'an audio signal (the sound itself)',
  control: 'a control signal (a smooth 0-1 value, like a knob)',
  logic: 'an on/off signal (like a switch)',
};

function err(code: string, message: string, detail: string, to: PortRef): Diagnostic {
  return { severity: 'error', code, message, detail, nodeId: to.node };
}

export function fakeValidateEdge(
  g: PatchGraph,
  from: PortRef,
  to: PortRef,
  defs: ReadonlyMap<BlockType, BlockDef>,
): Diagnostic | null {
  if (from.node === to.node) {
    return err(
      'WIRE_SELF',
      'A block cannot be wired into itself.',
      'Self-loops need a delay in the path; use a feedback block instead.',
      to,
    );
  }
  const fromNode = g.nodes.find((n) => n.id === from.node);
  const toNode = g.nodes.find((n) => n.id === to.node);
  const fromPort = fromNode && defs.get(fromNode.type)?.outputs.find((p) => p.id === from.port);
  const toPort = toNode && defs.get(toNode.type)?.inputs.find((p) => p.id === to.port);
  if (!fromPort || !toPort) {
    return err('WIRE_UNKNOWN_PORT', 'One end of this wire is not a real socket.', 'Unknown port id.', to);
  }
  if (fromPort.type !== toPort.type) {
    return err(
      'WIRE_TYPE_MISMATCH',
      `This socket carries ${kindWords[fromPort.type]}, but "${toPort.label}" expects ${kindWords[toPort.type]}. Match the colours: wires only join sockets of the same colour.`,
      `Port type ${fromPort.type} cannot connect to ${toPort.type}.`,
      to,
    );
  }
  if (g.edges.some((e) => e.to.node === to.node && e.to.port === to.port)) {
    return err(
      'WIRE_INPUT_TAKEN',
      `"${toPort.label}" already has a wire. An input can only listen to one thing; delete the old wire first, or use a Mixer.`,
      'Inputs accept a single edge.',
      to,
    );
  }
  // Cycle check: is `from.node` reachable from `to.node`?
  const seen = new Set<string>();
  const stack = [to.node];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === from.node) {
      return err(
        'WIRE_CYCLE',
        'This wire would make a loop, where the sound chases its own tail forever. Loops need a Delay block in them.',
        'Graph must be acyclic except through delay elements.',
        to,
      );
    }
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.edges) if (e.from.node === id) stack.push(e.to.node);
  }
  return null;
}
