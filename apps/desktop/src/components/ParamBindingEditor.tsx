/**
 * "Controlled by" for one bindable setting (brief §4.2): a fixed value, a knob, a switch, a wobble (LFO) or tap
 * tempo, each with a range in the setting's own units, a curve, smoothing and invert. Stores the contract's
 * sugar `ParamBinding`s; lowering turns them into hidden control blocks (ADR-011, ADR-013).
 */
import { useEffect, useState } from 'react';
import type { Curve, GraphNode, ParamBinding, ParamDef } from '@fxstudio/contracts';
import { blocks } from '../services.ts';
import { patchStore, usePatch } from '../store/index.ts';
import { unitLabel } from '../lib/format.ts';
import {
  clampRangeValue,
  CURVE_LABELS,
  firstFreeIndex,
  isSugar,
  KNOB_COUNT,
  makeBinding,
  SMOOTHING_ON_MS,
  SOURCE_LABELS,
  SWITCH_COUNT,
  type SourceKind,
  type Sugar,
} from '../lib/binding.ts';

/** The fixed value each bound setting had, so choosing "Fixed value" again gives it back. */
const lastConst = new Map<string, number>();
const constKey = (node: string, param: string) => `${node}\u0000${param}`;

export function rememberConst(node: string, param: string, v: number) {
  lastConst.set(constKey(node, param), v);
}

const SOURCE_ORDER: SourceKind[] = ['const', 'pot', 'switch', 'lfo', 'tap'];

/** The "Controlled by" menu. */
export function SourcePicker({ node, p }: { node: GraphNode; p: ParamDef }) {
  const graph = usePatch((s) => s.graph);
  const b = node.params[p.id];
  const kind: SourceKind = isSugar(b) ? b.kind : 'const';
  const choose = (k: SourceKind) => {
    if (k === kind) return;
    if (b?.kind === 'const' && typeof b.value === 'number') rememberConst(node.id, p.id, b.value);
    const fallback = lastConst.get(constKey(node.id, p.id)) ?? Number(p.default);
    const except = { node: node.id, param: p.id };
    const next = makeBinding(k, p, b, fallback, {
      pot: firstFreeIndex(graph, 'pot', except),
      switch: firstFreeIndex(graph, 'switch', except),
    });
    patchStore.getState().setBinding(node.id, p.id, next);
  };
  return (
    <select
      className="source-picker"
      value={kind}
      onChange={(e) => choose(e.target.value as SourceKind)}
      aria-label={`What controls ${p.label}`}
      title="Choose what sets this: a fixed value, or something that can change while you play"
      data-testid={`source-${p.id}`}
    >
      {SOURCE_ORDER.map((k) => (
        <option key={k} value={k}>
          {SOURCE_LABELS[k]}
        </option>
      ))}
    </select>
  );
}

/** A number box that commits on Enter or when you leave it. */
function NumberField({
  label,
  value,
  unit,
  onCommit,
  testId,
}: {
  label: string;
  value: number;
  unit: string;
  onCommit: (v: number) => void;
  testId: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v)) onCommit(v);
    else setText(String(value));
  };
  return (
    <label className="bind-field">
      <span>{label}</span>
      <span className="param-value-box">
        <input
          className="param-text mono"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          aria-label={`${label}${unit ? ` in ${unit}` : ''}`}
          data-testid={testId}
        />
        <span className="param-unit">{unit}</span>
      </span>
    </label>
  );
}

function curveName(c: Curve): 'linear' | 'log' | 'antilog' {
  return typeof c === 'string' ? c : 'linear';
}

/** Range, curve, smoothing and invert for a bound setting. */
export function BindingEditor({ node, p, b }: { node: GraphNode; p: ParamDef; b: Sugar }) {
  const set = (next: ParamBinding) => patchStore.getState().setBinding(node.id, p.id, next);
  const unit = unitLabel(p.unit);
  const id = (s: string) => `bind-${p.id}-${s}`;
  const rangeVal = (v: number) => Number(clampRangeValue(p, v).toFixed(6));
  const capNote =
    p.unit === 'dB' ? (
      <p className="bind-note">
        A knob, switch or wobble can only turn the sound down, so the loudest setting is 0 dB.
      </p>
    ) : null;

  if (b.kind === 'switch') {
    return (
      <div className="bind-editor" data-testid={`binding-${p.id}`} data-kind="switch">
        <label className="bind-field">
          <span>Switch</span>
          <select
            value={b.index}
            onChange={(e) => set({ ...b, index: Number(e.target.value) as typeof b.index })}
            aria-label={`Which switch controls ${p.label}`}
            data-testid={id('index')}
          >
            {Array.from({ length: SWITCH_COUNT }, (_, i) => (
              <option key={i} value={i}>
                Switch {i + 1}
              </option>
            ))}
          </select>
        </label>
        <NumberField
          label="When off"
          value={b.off}
          unit={unit}
          testId={id('off')}
          onCommit={(v) => set({ ...b, off: rangeVal(v) })}
        />
        <NumberField
          label="When on"
          value={b.on}
          unit={unit}
          testId={id('on')}
          onCommit={(v) => set({ ...b, on: rangeVal(v) })}
        />
        {capNote}
      </div>
    );
  }

  const lfoDef = blocks.get('control.lfo')?.params.find((q) => q.id === 'rate');
  const tapDef = blocks.get('control.tap')?.params.find((q) => q.id === 'range');
  // Tap tempo on a time setting follows the tapped time itself: only the longest time can be chosen.
  const tapTime = b.kind === 'tap' && p.unit === 'ms';

  return (
    <div className="bind-editor" data-testid={`binding-${p.id}`} data-kind={b.kind}>
      {b.kind === 'pot' && (
        <label className="bind-field">
          <span>Knob</span>
          <select
            value={b.index}
            onChange={(e) => set({ ...b, index: Number(e.target.value) as typeof b.index })}
            aria-label={`Which knob controls ${p.label}`}
            data-testid={id('index')}
          >
            {Array.from({ length: KNOB_COUNT }, (_, i) => (
              <option key={i} value={i}>
                Knob {i + 1}
              </option>
            ))}
          </select>
        </label>
      )}
      {b.kind === 'lfo' && (
        <NumberField
          label="Speed"
          value={b.rateHz}
          unit="Hz"
          testId={id('rate')}
          onCommit={(v) =>
            set({ ...b, rateHz: Math.min(lfoDef?.max ?? 20, Math.max(lfoDef?.min ?? 0.05, v)) })
          }
        />
      )}
      {tapTime ? (
        <NumberField
          label="Longest time"
          value={b.max}
          unit={unit}
          testId={id('max')}
          onCommit={(v) =>
            set({ ...b, min: 0, max: Math.min(tapDef?.max ?? v, Math.max(tapDef?.min ?? v, rangeVal(v))) })
          }
        />
      ) : (
        <>
          <NumberField
            label={b.kind === 'pot' ? 'Knob down' : 'Lowest'}
            value={b.min}
            unit={unit}
            testId={id('min')}
            onCommit={(v) => set({ ...b, min: rangeVal(v) })}
          />
          <NumberField
            label={b.kind === 'pot' ? 'Knob up' : 'Highest'}
            value={b.max}
            unit={unit}
            testId={id('max')}
            onCommit={(v) => set({ ...b, max: rangeVal(v) })}
          />
        </>
      )}
      <label className="bind-field">
        <span>Curve</span>
        <select
          value={curveName(b.curve)}
          onChange={(e) => set({ ...b, curve: e.target.value as Curve })}
          aria-label={`Curve for ${p.label}`}
          data-testid={id('curve')}
          title="How the setting moves as the control moves: evenly, slowly at first, or quickly at first"
        >
          {(Object.keys(CURVE_LABELS) as Array<keyof typeof CURVE_LABELS>).map((c) => (
            <option key={c} value={c}>
              {CURVE_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      <div className="bind-checks">
        {b.kind === 'pot' && (
          <label title="Uses the chip's smoothed knob reading, so fast turns glide instead of stepping">
            <input
              type="checkbox"
              checked={b.smoothingMs > 0}
              onChange={(e) => set({ ...b, smoothingMs: e.target.checked ? SMOOTHING_ON_MS : 0 })}
              data-testid={id('smooth')}
            />{' '}
            Smooth
          </label>
        )}
        <label title="Turn the control up and the setting goes down">
          <input
            type="checkbox"
            checked={b.invert}
            onChange={(e) => set({ ...b, invert: e.target.checked })}
            data-testid={id('invert')}
          />{' '}
          Reverse
        </label>
      </div>
      {capNote}
    </div>
  );
}
