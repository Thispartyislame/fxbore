import { useRef, type KeyboardEvent } from 'react';
import { useUi } from '../store/ui.ts';
import { CodePane } from './CodePane.tsx';
import { ResourcesPane } from './ResourcesPane.tsx';
import { TransportPane } from './TransportPane.tsx';
import { SnapshotsPane } from './SnapshotsPane.tsx';
import { PedalPanel } from './PedalPanel.tsx';

const TABS = [
  { id: 'code', label: 'Code', Panel: CodePane },
  { id: 'resources', label: 'Chip usage', Panel: ResourcesPane },
  { id: 'sim', label: 'Simulator', Panel: TransportPane },
  { id: 'snapshots', label: 'Snapshots & A/B', Panel: SnapshotsPane },
  { id: 'pedal', label: 'Real pedal', Panel: PedalPanel },
] as const;

export function BottomDock() {
  const tab = useUi((s) => s.dockTab);
  const setTab = useUi((s) => s.setDockTab);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onKeyDown = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let j = i;
    if (e.key === 'ArrowRight') j = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + TABS.length) % TABS.length;
    else return;
    e.preventDefault();
    const next = TABS[j]!.id;
    setTab(next);
    refs.current[next]?.focus();
  };

  return (
    <section className="dock" aria-label="Code, chip usage, simulator and real pedal">
      <div className="tabs" role="tablist" onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            className="tab"
            onClick={() => setTab(t.id)}
            data-testid={`tab-${t.id}`}
            data-tour={`tab-${t.id}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {/* Panels stay mounted so the simulator keeps its state while you look at the code. */}
      {TABS.map(({ id, Panel }) => (
        <div
          key={id}
          role="tabpanel"
          id={`panel-${id}`}
          aria-labelledby={`tab-${id}`}
          hidden={tab !== id}
          className="tab-panel"
        >
          <Panel />
        </div>
      ))}
    </section>
  );
}
