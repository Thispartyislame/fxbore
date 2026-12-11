import { useEffect, useState } from 'react';
import { GlossaryText } from './Glossary.tsx';
import type { BlockDef, GraphNode, ParamDef } from '@fxstudio/contracts';
import { blocks } from '../services.ts';
import { patchStore, useCompiled, usePatch } from '../store/index.ts';
import { formatValue, numberText, sliderValue, toSlider, typedValue, unitLabel } from '../lib/format.ts';
import { isBindable, isSugar, sugarSourceText } from '../lib/binding.ts';
import { BindingEditor, SourcePicker } from './ParamBindingEditor.tsx';
import { RESOURCE_INFO } from '../lib/resources.ts';
import { LessonCard } from './LessonCard.tsx';
import { HearIt } from './HearIt.tsx';
import { edgeIdFor } from '@fxstudio/graph';

const SLIDER_STEPS = 1000;

function NumberParam({ node, p, value }: { node: GraphNode; p: ParamDef; value: number }) {
  const [text, setText] = useState(numberText(value));
  useEffect(() => setText(numberText(value)), [value]);
  const set = (v: number) => patchStore.getState().setParam(node.id, p.id, v);
  const commitText = () => {
    if (text === numberText(value)) return; // unchanged: keep the exact value behind the rounded text
    const v = typedValue(text, p);
    if (v === null) setText(numberText(value));
    else {
      set(v);
      setText(numberText(v)); // shows the rounded or clamped value even when the setting didn't change
    }
  };
  const def = typeof p.default === 'number' ? p.default : undefined;
  const defPos = def === undefined ? undefined : toSlider(p, def);
  const isDefault = def !== undefined && value === def;
  return (
    <div className="param-number">
      <span className="slider-wrap">
        <input
          type="range"
          min={0}
          max={SLIDER_STEPS}
          value={Math.round(toSlider(p, value) * SLIDER_STEPS)}
          onChange={(e) => set(sliderValue(p, Number(e.target.value) / SLIDER_STEPS))}
          onDoubleClick={() => def !== undefined && set(def)}
          aria-label={p.label}
          aria-valuetext={formatValue(value, p.unit)}
          title={
            def === undefined
              ? undefined
              : `Double-click to go back to ${formatValue(def, p.unit)}. The slider sticks there as you drag past.`
          }
          id={`param-${p.id}`}
        />
        {defPos !== undefined && (
          <span
            className={`slider-default${isDefault ? ' is-at' : ''}`}
            style={{ left: `calc(8px + ${defPos} * (100% - 16px))` }}
            aria-hidden="true"
            data-testid={`default-mark-${p.id}`}
          />
        )}
      </span>
      <span className="param-value-box">
        <input
          className="param-text mono"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => e.key === 'Enter' && commitText()}
          aria-label={`${p.label} value in ${p.unit === 'none' ? 'units' : p.unit}`}
        />
        <span className="param-unit">{unitLabel(p.unit)}</span>
      </span>
    </div>
  );
}

function ParamControl({ node, p }: { node: GraphNode; p: ParamDef }) {
  const b = node.params[p.id];
  const graph = usePatch((s) => s.graph);
  if (b?.kind === 'wire') {
    // ADR-011: a wire into the param's port replaces the slider until it's unwired.
    const src = graph.nodes.find((n) => n.id === b.from.node);
    const title = src?.label ?? (src && blocks.get(src.type)?.title) ?? b.from.node;
    const to = { node: node.id, port: p.id };
    return (
      <span className="param-bound" data-testid={`bound-${p.id}`}>
        Controlled by {title}
        <button
          type="button"
          className="btn btn-small"
          onClick={() => patchStore.getState().removeElements([], [edgeIdFor(b.from, to)])}
          title="Remove the wire and get the slider back"
        >
          Unwire
        </button>
      </span>
    );
  }
  if (isSugar(b)) {
    if (isBindable(p)) return <BindingEditor node={node} p={p} b={b} />;
    // Only a hand-edited file can bind a fixed-only setting; lowering ignores it and reports why.
    return (
      <span className="param-bound" data-testid={`bound-${p.id}`}>
        Controlled by {sugarSourceText(b)}
      </span>
    );
  }
  const value = b?.kind === 'const' ? b.value : p.default;
  if (p.kind === 'number') return <NumberParam node={node} p={p} value={Number(value)} />;
  if (p.kind === 'enum') {
    return (
      <select
        id={`param-${p.id}`}
        value={String(value)}
        onChange={(e) => patchStore.getState().setParam(node.id, p.id, e.target.value)}
      >
        {p.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      id={`param-${p.id}`}
      type="checkbox"
      checked={Boolean(value)}
      onChange={(e) => patchStore.getState().setParam(node.id, p.id, e.target.checked)}
    />
  );
}

function ParamHelp({ p }: { p: ParamDef | undefined }) {
  if (!p) {
    return (
      <div className="param-help param-help-empty" aria-live="polite">
        Point at a setting to see what it does.
      </div>
    );
  }
  return (
    <div className="param-help" aria-live="polite" data-testid="param-help">
      <p className="param-help-what">
        <strong>{p.label}:</strong> <GlossaryText text={p.docs.what} />
      </p>
      <dl>
        <dt>Low</dt>
        <dd>
          <GlossaryText text={p.docs.low} />
        </dd>
        <dt>Middle</dt>
        <dd>
          <GlossaryText text={p.docs.mid} />
        </dd>
        <dt>High</dt>
        <dd>
          <GlossaryText text={p.docs.high} />
        </dd>
        <dt>Try</dt>
        <dd>
          <GlossaryText text={p.docs.sensibleRange} />
        </dd>
      </dl>
    </div>
  );
}

function LearnMore({ def, nodeId }: { def: BlockDef; nodeId: string }) {
  const { report } = useCompiled();
  const cost = report.byNode[nodeId] ?? {};
  const costEntries = Object.entries(cost).filter(([, v]) => (v ?? 0) > 0) as [
    keyof typeof RESOURCE_INFO,
    number,
  ][];
  return (
    <details className="learn-more">
      <summary>Learn more</summary>
      <div className="learn-more-body">
        <h4>Where you hear it</h4>
        <p>
          <GlossaryText text={def.docs.realWorld} />
        </p>
        <h4>Try this</h4>
        <ul>
          {def.docs.tryThis.map((t) => (
            <li key={t}>
              <GlossaryText text={t} />
            </li>
          ))}
        </ul>
        <h4>Common mistakes</h4>
        <ul>
          {def.docs.commonMistakes.map((t) => (
            <li key={t}>
              <GlossaryText text={t} />
            </li>
          ))}
        </ul>
        <details className="under-the-hood">
          <summary>Under the hood</summary>
          <p>
            <GlossaryText text={def.docs.underTheHood.concept} />
          </p>
          {costEntries.length > 0 && (
            <p>
              Uses: {costEntries.map(([k, v]) => `${v} ${RESOURCE_INFO[k].label.toLowerCase()}`).join(', ')}.
              See the Code tab for the exact instructions.
            </p>
          )}
        </details>
      </div>
    </details>
  );
}

/** The pedal's name, shown when no block is selected. Save uses it for the file name. */
function PedalName() {
  const name = usePatch((s) => s.graph.globals.programName);
  const [text, setText] = useState(name);
  useEffect(() => setText(name), [name]);
  const commit = () => {
    if (text.trim() && text.trim() !== name) patchStore.getState().setProgramName(text);
    else setText(name); // empty: keep the old name
  };
  return (
    <label className="pedal-name">
      <span>Pedal name</span>
      <input
        value={text}
        maxLength={60}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        title="Your pedal's name. Saving uses it for the file name."
        data-testid="pedal-name"
      />
    </label>
  );
}

export function Inspector() {
  const selection = usePatch((s) => s.selection);
  const graph = usePatch((s) => s.graph);
  const [hover, setHover] = useState<string | null>(null);
  const node =
    selection.nodes.length === 1 ? graph.nodes.find((n) => n.id === selection.nodes[0]) : undefined;
  const def = node && blocks.get(node.type);
  useEffect(() => setHover(null), [node?.id]);

  let body;
  if (selection.nodes.length > 1) {
    body = (
      <p className="panel-hint">{selection.nodes.length} blocks selected. Press Delete to remove them.</p>
    );
  } else if (node && !def) {
    body = (
      <div className="panel-hint" data-testid="inspector-missing">
        <p>
          <strong>This block isn&rsquo;t in this version of FXCore Studio.</strong>
        </p>
        <p>
          The patch was made with a block this app doesn&rsquo;t know, so it can&rsquo;t make a sound or show
          settings. Your pedal won&rsquo;t play until you remove it.
        </p>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => patchStore.getState().removeElements([node.id])}
          data-testid="inspector-missing-delete"
        >
          Delete this block
        </button>
        <p className="mono" title="The block's type, as saved in the file">
          {node.type}
        </p>
      </div>
    );
  } else if (!node || !def) {
    body = (
      <div className="panel-hint">
        <PedalName />
        <p>Click a block on the canvas to see and change its settings here.</p>
        <p>
          New here? Every block explains itself: select one and open <em>Learn more</em>.
        </p>
      </div>
    );
  } else {
    const hovered = def.params.find((p) => p.id === hover);
    body = (
      <>
        <header className="inspector-head">
          <h3>{node.label ?? def.title}</h3>
          <p className="one-liner" data-testid="one-liner">
            <GlossaryText text={def.docs.oneLiner} />
          </p>
          <HearIt def={def} node={node} />
          <LearnMore def={def} nodeId={node.id} />
        </header>
        {def.params.length === 0 ? (
          <p className="panel-hint">This block has no settings.</p>
        ) : (
          <ul className="param-list">
            {def.params.map((p) => (
              <li
                key={p.id}
                className={`param${hover === p.id ? ' is-hovered' : ''}`}
                onMouseEnter={() => setHover(p.id)}
                onFocus={() => setHover(p.id)}
                data-testid={`param-${p.id}`}
              >
                <div className="param-label">
                  <label htmlFor={`param-${p.id}`}>{p.label}</label>
                  {isBindable(p) && node.params[p.id]?.kind !== 'wire' && <SourcePicker node={node} p={p} />}
                </div>
                <ParamControl node={node} p={p} />
              </li>
            ))}
          </ul>
        )}
        {def.params.length > 0 && <ParamHelp p={hovered} />}
      </>
    );
  }

  return (
    <aside className="inspector" aria-label="Inspector">
      <LessonCard />
      <section data-tour="inspector" aria-label="Settings">
        <h2 className="panel-title">Settings</h2>
        {body}
      </section>
    </aside>
  );
}
