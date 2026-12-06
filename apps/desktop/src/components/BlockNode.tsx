import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { ParamDef, PortDef, PortType } from '@fxstudio/contracts';
import { portsOf } from '@fxstudio/graph';
import { inHandle, outHandle, type BlockFlowNode } from '../lib/flow.ts';
import { formatValue } from '../lib/format.ts';

export const PORT_WORDS: Record<PortType, string> = {
  audio: 'Audio: the sound itself',
  control: 'Control: a smooth 0 to 1 value, like a knob',
  logic: 'On/off: like a switch',
};

function Port({ port, dir }: { port: PortDef; dir: 'in' | 'out' }) {
  const tip = `${port.label} (${dir === 'in' ? 'input' : 'output'}). ${PORT_WORDS[port.type]}`;
  return (
    <div className={`port-row port-row-${dir}`} title={tip}>
      <Handle
        type={dir === 'in' ? 'target' : 'source'}
        position={dir === 'in' ? Position.Left : Position.Right}
        id={dir === 'in' ? inHandle(port.id) : outHandle(port.id)}
        className={`port port-${port.type}`}
        aria-label={tip}
        data-testid={`port-${dir}-${port.id}`}
      />
      <span className="port-label">{port.label}</span>
    </div>
  );
}

function paramSummary(p: ParamDef, value: unknown): string {
  if (p.kind === 'number' && typeof value === 'number') return formatValue(value, p.unit);
  if (p.kind === 'enum') return p.options?.find((o) => o.value === value)?.label ?? String(value);
  if (p.kind === 'bool') return value ? 'On' : 'Off';
  return String(value);
}

function BlockNodeImpl({ data, selected }: NodeProps<BlockFlowNode>) {
  const { node, def } = data;
  if (!def) {
    return <div className="block block-missing">Missing block: {node.type}</div>;
  }
  // ADR-011: bindable number params are drawn as extra control inputs with the param's id.
  const { inputs, outputs } = portsOf(node, def);
  const rows = Math.max(inputs.length, outputs.length);
  return (
    <div
      className={`block cat-${def.category}${selected ? ' is-selected' : ''}`}
      data-testid={`node-${node.id}`}
      data-tour={`node:${node.id}`}
      data-block-type={def.type}
    >
      <div className="block-head">
        <span className="block-title">{node.label ?? def.title}</span>
        <span className="block-id">{node.id}</span>
      </div>
      <div className="block-ports">
        {Array.from({ length: rows }, (_, i) => {
          const inp = inputs[i];
          const out = outputs[i];
          return (
            <div className="port-pair" key={i}>
              <div className="port-cell">{inp && <Port port={inp} dir="in" />}</div>
              <div className="port-cell port-cell-out">{out && <Port port={out} dir="out" />}</div>
            </div>
          );
        })}
      </div>
      {def.params.length > 0 && (
        <ul className="block-params">
          {def.params.map((p) => {
            const b = node.params[p.id];
            const text =
              b?.kind === 'const' ? paramSummary(p, b.value) : b ? 'controlled' : paramSummary(p, p.default);
            return (
              <li key={p.id}>
                <span>{p.label}</span>
                <span className="mono">{text}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export const BlockNode = memo(BlockNodeImpl);
