import type { ResourceKind } from '@fxstudio/contracts';
import { useCompiled, usePatch } from '../store/index.ts';
import { RESOURCE_INFO, RESOURCE_ORDER, meterFill, meterLevel, topConsumers } from '../lib/resources.ts';

const LEVEL_WORDS = { ok: 'Plenty left', warn: 'Getting full', over: 'Too much! The chip cannot run this.' };

function Meter({ kind, hero }: { kind: ResourceKind; hero?: boolean }) {
  const { report } = useCompiled();
  const graph = usePatch((s) => s.graph);
  const used = report.used[kind] ?? 0;
  const avail = report.available[kind] ?? 0;
  const level = meterLevel(used, avail);
  const info = RESOURCE_INFO[kind];
  const pct = Math.round((avail > 0 ? used / avail : 0) * 100);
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
        <span className="meter-num mono">
          {used} / {avail} <span className="meter-pct">({pct}%)</span>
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

export function ResourcesPane() {
  const [hero, ...rest] = RESOURCE_ORDER;
  return (
    <div className="resources-pane">
      <p className="pane-hint">
        The chip is small. These bars show how much of it your pedal uses. Point at a bar to learn what it
        means.
      </p>
      <ul className="meters">
        {hero && <Meter kind={hero} hero />}
        {rest.map((k) => (
          <Meter key={k} kind={k} />
        ))}
      </ul>
    </div>
  );
}
