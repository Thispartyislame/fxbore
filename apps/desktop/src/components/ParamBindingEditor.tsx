/**
 * "Controlled by" for one bindable setting (brief §4.2): a fixed value, a knob, a switch, a wobble (LFO) or tap
 * tempo, each with a range in the setting's own units, a curve, smoothing and invert. Stores the contract's
 * sugar `ParamBinding`s; lowering turns them into hidden control blocks (ADR-011, ADR-013).
 */
import { useEffect, useState } from 'react';
import type { Curve, GraphNode, ParamBinding, ParamDef } from '@fxstudio/contracts';
import { blocks } from '../services.ts';
import { patchStore, usePatch } from '../store/index.ts';
import { numberText, unitLabel } from '../lib/format.ts';
import {
  choiceOptions,
  clampRangeValue,
  CURVE_LABELS,
  firstFreeIndex,
  isCappedWhenBound,
  isChoice,
  isSugar,
  KNOB_COUNT,
  makeBinding,
  potZones,
  potZonesText,
  shortOptionLabel,
  SMOOTHING_ON_MS,
  SOURCE_LABELS,
  sourcesFor,
  tapsExactly,
  SWITCH_COUNT,
  type SourceKind,
  type Sugar,
} from '../lib/binding.ts';

type ConstValue = number | string | boolean;

/**
 * The fixed value each bound setting had, so choosing "Fixed value" again gives it back. Only for the patch
 * it came from: node ids like gain-1 repeat in every patch, so a newly loaded patch starts with none.
 */
const lastConst = new Map<string, ConstValue>();
let lastConstSeq = -1;
const constKey = (node: string, param: string) => `${node}\u0000${param}`;

function constsOfThisPatch() {
  const seq = patchStore.getState().loadSeq;
  if (seq !== lastConstSeq) {
    lastConst.clear();
    lastConstSeq = seq;
  }
  return lastConst;
}

export function rememberConst(node: string, param: string, v: ConstValue) {
  constsOfThisPatch().set(constKey(node, param), v);
}

/** The fixed value `param` of `node` had before it was bound, in the patch loaded now. */
export function rememberedConst(node: string, param: string): ConstValue | undefined {
  return constsOfThisPatch().get(constKey(node, param));
}

/** The "Controlled by" menu. */
export function SourcePicker({ node, p }: { node: GraphNode; p: ParamDef }) {
  const graph = usePatch((s) => s.graph);
  const b = node.params[p.id];
  const kind: SourceKind = isSugar(b) ? b.kind : 'const';
  const choose = (k: SourceKind) => {
    if (k === kind) return;
    if (b?.kind === 'const') rememberConst(node.id, p.id, b.value);
    const fallback = rememberedConst(node.id, p.id) ?? (isChoice(p) ? p.default : Number(p.default));
    const except = { node: node.id, param: p.id };
    const next = makeBinding(
      k,
      p,
      b,
      fallback,
      {
        pot: firstFreeIndex(graph, 'pot', except),
        switch: firstFreeIndex(graph, 'switch', except),
      },
      node.type,
    );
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
      {(sourcesFor(p).includes(kind) ? sourcesFor(p) : [...sourcesFor(p), kind]).map((k) => (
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
  const [text, setText] = useState(numberText(value));
  useEffect(() => setText(numberText(value)), [value]);
  const commit = () => {
    if (text === numberText(value)) return; // unchanged: keep the exact value behind the rounded text
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v)) onCommit(v);
    else setText(numberText(value));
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
  const rangeVal = (v: number) => Number(clampRangeValue(p, v, node.type).toFixed(6));
  if (isChoice(p)) return <ChoiceBindingEditor node={node} p={p} b={b} />;
  const capNote =
    p.unit === 'dB' && isCappedWhenBound(node.type, p) ? (
      <p className="bind-note">
        A pot, switch or wobble can only turn the sound down, so the loudest setting is 0 dB.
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
  // ADR-023: a time or a speed on tap follows the taps exactly; curve and reverse don't apply to it.
  const tapExact = b.kind === 'tap' && tapsExactly(p);
  const settingMin = p.min ?? 0;

  return (
    <div className="bind-editor" data-testid={`binding-${p.id}`} data-kind={b.kind}>
      {b.kind === 'pot' && (
        <label className="bind-field">
          <span>Pot</span>
          <select
            value={b.index}
            onChange={(e) => set({ ...b, index: Number(e.target.value) as typeof b.index })}
            aria-label={`Which pot controls ${p.label}`}
            data-testid={id('index')}
          >
            {Array.from({ length: KNOB_COUNT }, (_, i) => (
              <option key={i} value={i}>
                Pot {i + 1}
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
            set({
              ...b,
              min: settingMin,
              max: Math.min(
                Math.min(tapDef?.max ?? Infinity, p.max ?? Infinity),
                Math.max(Math.max(tapDef?.min ?? -Infinity, settingMin), rangeVal(v)),
              ),
            })
          }
        />
      ) : (
        <>
          <NumberField
            label={b.kind === 'pot' ? 'Pot down' : 'Lowest'}
            value={b.min}
            unit={unit}
            testId={id('min')}
            onCommit={(v) => set({ ...b, min: rangeVal(v) })}
          />
          <NumberField
            label={b.kind === 'pot' ? 'Pot up' : 'Highest'}
            value={b.max}
            unit={unit}
            testId={id('max')}
            onCommit={(v) => set({ ...b, max: rangeVal(v) })}
          />
        </>
      )}
      {!tapExact && (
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
      )}
      {/* ADR-023: a time follows the tap gap; a speed in Hz makes one cycle per tap. Both stay in range. */}
      {b.kind === 'tap' && (tapTime || p.unit === 'Hz') && (
        <p className="bind-note" data-testid={id('tap-note')}>
          {tapTime
            ? 'Follows the time between your taps, up to the longest time.'
            : 'One cycle per tap: tap faster and it speeds up. It stays between Lowest and Highest.'}
        </p>
      )}
      <div className="bind-checks">
        {b.kind === 'pot' && (
          <label title="Uses the chip's smoothed pot reading, so fast turns glide instead of stepping">
            <input
              type="checkbox"
              checked={b.smoothingMs > 0}
              onChange={(e) => set({ ...b, smoothingMs: e.target.checked ? SMOOTHING_ON_MS : 0 })}
              data-testid={id('smooth')}
            />{' '}
            Smooth
          </label>
        )}
        {!tapExact && (
          <label title="Turn the control up and the setting goes down">
            <input
              type="checkbox"
              checked={b.invert}
              onChange={(e) => set({ ...b, invert: e.target.checked })}
              data-testid={id('invert')}
            />{' '}
            Reverse
          </label>
        )}
      </div>
      {capNote}
    </div>
  );
}

/** Pot or switch on a choice (ADR-019): the pot's travel split into zones, or the switch's two options. */
function ChoiceBindingEditor({ node, p, b }: { node: GraphNode; p: ParamDef; b: Sugar }) {
  const set = (next: ParamBinding) => patchStore.getState().setBinding(node.id, p.id, next);
  const id = (s: string) => `bind-${p.id}-${s}`;
  const options = choiceOptions(p);

  if (b.kind === 'switch') {
    const optionSelect = (label: string, value: number, key: 'off' | 'on') => (
      <label className="bind-field is-wide">
        <span>{label}</span>
        <select
          value={value}
          onChange={(e) => set({ ...b, [key]: Number(e.target.value) })}
          aria-label={`${p.label} ${label.toLowerCase()}`}
          data-testid={id(key)}
        >
          {options.map((o, i) => (
            <option key={String(o.value)} value={i}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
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
        {optionSelect('When off', b.off, 'off')}
        {optionSelect('When on', b.on, 'on')}
        {options.length > 2 && (
          <p className="bind-note" data-testid={id('switch-note')}>
            A switch has two positions, so it picks between two of the {options.length} choices. To reach all{' '}
            {options.length}, use a pot.
          </p>
        )}
      </div>
    );
  }

  if (b.kind === 'pot') {
    const zones = potZones(p, b.invert);
    return (
      <div className="bind-editor" data-testid={`binding-${p.id}`} data-kind="pot">
        <label className="bind-field">
          <span>Pot</span>
          <select
            value={b.index}
            onChange={(e) => set({ ...b, index: Number(e.target.value) as typeof b.index })}
            aria-label={`Which pot controls ${p.label}`}
            data-testid={id('index')}
          >
            {Array.from({ length: KNOB_COUNT }, (_, i) => (
              <option key={i} value={i}>
                Pot {i + 1}
              </option>
            ))}
          </select>
        </label>
        <div className="bind-zones" data-testid={id('zones')} title={potZonesText(p, b)}>
          <p>Turn Pot {b.index + 1} to pick:</p>
          <ul>
            {zones.map((z) => (
              <li key={z.where}>
                <span className="bind-zone-where">{z.where}:</span> {z.label}
              </li>
            ))}
          </ul>
        </div>
        <div className="bind-checks">
          <label title="Turn the pot up to go back through the choices">
            <input
              type="checkbox"
              checked={b.invert}
              onChange={(e) => set({ ...b, invert: e.target.checked })}
              data-testid={id('invert')}
            />{' '}
            Reverse
          </label>
        </div>
      </div>
    );
  }

  // Only a hand-edited file puts a wobble or tap tempo on a choice; say what it follows.
  return (
    <div className="bind-editor" data-testid={`binding-${p.id}`} data-kind={b.kind}>
      <p className="bind-note">
        Picks among {options.map((o) => shortOptionLabel(o.label)).join(', ')} as it moves.
      </p>
    </div>
  );
}
