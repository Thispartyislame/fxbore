import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useUi, type DockTab } from '../store/ui.ts';
import { useLesson } from '../lessons/index.ts';
import { findTarget } from './HighlightOverlay.tsx';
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

/** Tabs Learn mode hides (unless a lesson step points at them), to keep a beginner's screen quiet. */
export const LEARN_HIDDEN_TABS: readonly DockTab[] = ['code', 'resources'];
/** Learn mode puts the Simulator first. */
const LEARN_ORDER: readonly DockTab[] = ['sim', 'snapshots', 'pedal', 'code', 'resources'];

/** The dock tab a lesson highlight points at or inside, or null. */
export function tabOfTarget(target: string | null): DockTab | null {
  if (!target) return null;
  const direct = TABS.find((t) => target === `tab-${t.id}`);
  if (direct) return direct.id;
  const panel = findTarget(target)?.closest('[role="tabpanel"]');
  const id = panel?.id.startsWith('panel-') ? panel.id.slice(6) : null;
  return TABS.find((t) => t.id === id)?.id ?? null;
}

export function BottomDock() {
  const tab = useUi((s) => s.dockTab);
  const setTab = useUi((s) => s.setDockTab);
  const learn = useUi((s) => s.learnMode === 'beginner');
  const highlight = useLesson((s) => s.highlight);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const targeted = learn ? tabOfTarget(highlight) : null;
  const tabs = learn
    ? LEARN_ORDER.map((id) => TABS.find((t) => t.id === id)!).filter(
        (t) => !LEARN_HIDDEN_TABS.includes(t.id) || t.id === targeted,
      )
    : TABS;

  // Learn mode turned on (or the lesson step that showed a hidden tab moved on): back to the Simulator.
  useEffect(() => {
    if (learn && LEARN_HIDDEN_TABS.includes(tab) && tab !== targeted) setTab('sim');
  }, [learn, tab, targeted, setTab]);

  const onKeyDown = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === tab);
    let j = i;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else return;
    e.preventDefault();
    const next = tabs[j]!.id;
    setTab(next);
    refs.current[next]?.focus();
  };

  return (
    <section className="dock" aria-label="Code, chip usage, simulator and real pedal">
      <div className="tabs" role="tablist" onKeyDown={onKeyDown} data-learn={learn ? 'on' : 'off'}>
        {tabs.map((t) => (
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
