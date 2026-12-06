import type { ResourceKind } from '@fxstudio/contracts';
import { useCompiled, usePatch } from '../store/index.ts';
import { isUnknown } from '../services.ts';
import { DiagnosticList } from './DiagnosticList.tsx';
import {
  UNKNOWN_WHY,
  UNKNOWN_WHY_DEFAULT,
  RESOURCE_INFO,
  RESOURCE_ORDER,
  meterFill,
  meterLevel,
  percentText,
  topConsumers,
} from '../lib/resources.ts';

const LEVEL_WORDS = { ok: 'Plenty left', warn: 'Getting full', over: 'Too much! The chip cannot run this.' };

function Meter({ kind, hero }: { kind: ResourceKind; hero?: boolean }) {
  const { report } = useCompiled();
  const graph = usePatch((s) => s.graph);
  const info = RESOURCE_INFO[kind];
  const avail = report.available[kind] ?? 0;
  if (isUnknown(report, kind)) return <UnknownMeter kind={kind} hero={hero} />;
  const used = report.used[kind] ?? 0;
  const level = meterLevel(used, avail);
  const top = topConsumers(report, kind).map(({ nodeId, amount }) => {
    const n = graph.nodes.find((x) => x.id === nodeId);
    return `${n?.label ?? nodeId}: ${amount}`;
  });
  const tip = `${info.beginner}\n\n${info.expert}${top.length ? `\nBiggest users: ${top.join(', ')}` : ''}`;
  return (
    <li
      className={`meter meter-${level}${hero ? ' meter-hero' : ''}`}
      title={tip}
      data-testid={`meter-${kind}`}
    >
      <div className="meter-head">
        <span className="meter-label">{info.label}</span>
        <span className="meter-num mono" data-testid={`meter-${kind}-value`}>
          {used} / {avail} <span className="meter-pct">({percentText(used, avail)})</span>
        </span>
      </div>
      <div
        className="meter-bar"
        role="meter"
        aria-label={info.label}
        aria-valuemin={0}
        aria-valuemax={avail}
        aria-valuenow={used}
        aria-valuetext={`${used} of ${avail} used. ${LEVEL_WORDS[level]}`}
      >
        <div className="meter-fill" style={{ width: `${meterFill(used, avail) * 100}%` }} />
      </div>
      {hero && <p className="meter-desc">{info.beginner}</p>}
      {level !== 'ok' && <p className="meter-warn">{LEVEL_WORDS[level]}</p>}
    </li>
  );
}

/** A resource the pipeline could not compute: says "unknown" and why, never a number. */
function UnknownMeter({ kind, hero }: { kind: ResourceKind; hero?: boolean }) {
  const info = RESOURCE_INFO[kind];
  const why = UNKNOWN_WHY[kind] ?? UNKNOWN_WHY_DEFAULT;
  return (
    <li
      className={`meter meter-unknown${hero ? ' meter-hero' : ''}`}
      title={`${why}\n\n${info.expert}`}
      data-testid={`meter-${kind}`}
    >
      <div className="meter-head">
        <span className="meter-label">{info.label}</span>
        <span className="meter-num mono" data-testid={`meter-${kind}-value`}>
          unknown
        </span>
      </div>
      <div className="meter-bar" role="meter" aria-label={info.label} aria-valuetext={`Unknown. ${why}`} />
      {hero && <p className="meter-unknown-why">{why}</p>}
    </li>
  );
}

export function ResourcesPane() {
  const [hero, ...rest] = RESOURCE_ORDER;
  const { diagnostics } = useCompiled();
  const resourceProblems = diagnostics.filter((d) => d.code.startsWith('RES_'));
  return (
    <div className="resources-pane">
      <p className="pane-hint">
        The chip is small. These bars show how much of it your pedal uses. Point at a bar to learn what it
        means.
      </p>
      <DiagnosticList diagnostics={resourceProblems} testId="resource-problems" />
      <ul className="meters">
        {hero && <Meter kind={hero} hero />}
        {rest.map((k) => (
          <Meter key={k} kind={k} />
        ))}
      </ul>
    </div>
  );
}
