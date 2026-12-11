/**
 * Snapshots and A/B compare (brief §4.4). A snapshot remembers every setting; recalling one is an undo step.
 * A/B plays two versions one at a time, level-matched: both are measured on the emulator and the louder one is
 * turned down by the difference, so "better" never just means "louder".
 */
import { useEffect, useRef, useState } from 'react';
import { loadProject, ProjectLoadError, simImage } from '../services.ts';
import { compileCached, patchStore, usePatch } from '../store/index.ts';
import { choiceName, graphForChoice, useAb, type AbSide } from '../store/ab.ts';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { matchTrims } from '../lib/loudness.ts';
import { measureInWorker } from '../lib/measureClient.ts';
import { useNotice } from '../store/notice.ts';

/** Wait this long after the last change before measuring loudness again. */
export const MATCH_DEBOUNCE_MS = 400;

const db = (v: number) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)} dB` : 'silent');

function SnapshotList() {
  const snapshots = usePatch((s) => s.snapshots);
  const store = patchStore.getState();
  return (
    <section className="snap-col" aria-label="Snapshots">
      <div className="snap-head">
        <h3>Snapshots</h3>
        <button type="button" className="btn" onClick={() => store.saveSnapshot()} data-testid="snap-save">
          Save snapshot
        </button>
      </div>
      {snapshots.length === 0 ? (
        <p className="pane-hint">
          A snapshot remembers every setting of every block, so you can try ideas and jump back. They are
          saved in your project file.
        </p>
      ) : (
        <ul className="snap-list" data-testid="snap-list">
          {snapshots.map((s) => (
            <li key={s.id} data-testid={`snap-${s.id}`}>
              <input
                className="snap-name"
                defaultValue={s.name}
                key={s.name}
                aria-label={`Name of ${s.name}`}
                onBlur={(e) => store.renameSnapshot(s.id, e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              />
              <button
                type="button"
                className="btn btn-small"
                onClick={() => patchStore.getState().recallSnapshot(s.id)}
                title="Put these settings back (you can undo this)"
                data-testid={`snap-recall-${s.id}`}
              >
                Recall
              </button>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => store.deleteSnapshot(s.id)}
                aria-label={`Delete ${s.name}`}
                data-testid={`snap-delete-${s.id}`}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ChoiceSelect({ side }: { side: AbSide }) {
  const snapshots = usePatch((s) => s.snapshots);
  const ab = useAb();
  const notice = useNotice((s) => s.show);
  const fileRef = useRef<HTMLInputElement>(null);
  const value = side === 'a' ? ab.a : ab.b;
  const openFile = async (f: File) => {
    try {
      const r = loadProject(await f.text());
      ab.setOther({ name: r.project.patch.globals.programName || f.name, graph: r.project.patch });
      ab.setChoice(side, 'file');
    } catch (e) {
      if (e instanceof ProjectLoadError) notice(e.diagnostic);
      else notice({ severity: 'error', message: "That file couldn't be opened.", detail: String(e) });
    }
  };
  return (
    <label className="field">
      <span>{side.toUpperCase()} plays</span>
      <select
        value={value}
        onChange={(e) => {
          if (e.target.value === 'open-file') fileRef.current?.click();
          else ab.setChoice(side, e.target.value);
        }}
        data-testid={`ab-choice-${side}`}
      >
        <option value="now">Now (the canvas)</option>
        {snapshots.map((s) => (
          <option key={s.id} value={`snap:${s.id}`}>
            {s.name}
          </option>
        ))}
        {ab.other && <option value="file">File: {ab.other.name}</option>}
        <option value="open-file">Another patch file…</option>
      </select>
      <input
        ref={fileRef}
        type="file"
        accept=".fxstudio,application/json"
        hidden
        data-testid={`ab-file-${side}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openFile(f);
          e.target.value = '';
        }}
      />
    </label>
  );
}

/** Measures both sides on the emulator whenever what they play changes, and stores the trims. */
function useLevelMatch() {
  const graph = usePatch((s) => s.graph);
  const snapshots = usePatch((s) => s.snapshots);
  const ab = useAb();
  const source = usePlayer((s) => s.sourceKey);
  const controls = useControls((s) => s.controls);
  const ga = graphForChoice(ab.a, graph, snapshots, ab.other);
  const gb = graphForChoice(ab.b, graph, snapshots, ab.other);
  const ra = ga && compileCached(ga);
  const rb = gb && compileCached(gb);
  const ia = ra && simImage(ra);
  const ib = rb && simImage(rb);
  const key =
    ia && ib
      ? `${ia.digest}|${ib.digest}|${source}|${JSON.stringify(controls)}|${ga.globals.sampleRate}|${gb.globals.sampleRate}`
      : null;

  useEffect(() => {
    if (!ab.on || !ab.matchLevels || !key || !ia || !ib || !ga || !gb) return;
    if (useAb.getState().match?.key === key) return;
    let live = true;
    const t = setTimeout(() => {
      useAb.getState().setMatch(useAb.getState().match, 'measuring');
      // Each side at its own sample rate (another patch file may use a different one), as the simulator plays it.
      const rateA = ga.globals.sampleRate;
      const rateB = gb.globals.sampleRate;
      const measured =
        rateA === rateB
          ? measureInWorker([ia, ib], source, controls, rateA)
          : Promise.all([
              measureInWorker([ia], source, controls, rateA),
              measureInWorker([ib], source, controls, rateB),
            ]).then(([a, b]) => [a[0], b[0]]);
      measured.then(
        ([la, lb]) => {
          if (!live || !la || !lb) return;
          useAb.getState().setMatch({
            key,
            loudnessDb: { a: la.rmsDb, b: lb.rmsDb },
            trimDb: matchTrims(la.rmsDb, lb.rmsDb),
            clipped: { a: la.clippedSamples > 0, b: lb.clippedSamples > 0 },
          });
        },
        (e: unknown) => {
          if (live) useAb.getState().setMatch(null, 'error', e instanceof Error ? e.message : String(e));
        },
      );
    }, MATCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [ab.on, ab.matchLevels, key]);
  return key;
}

function MatchText({ matchKey }: { matchKey: string | null }) {
  const ab = useAb();
  const snapshots = usePatch((s) => s.snapshots);
  if (!ab.matchLevels)
    return (
      <p className="pane-hint" data-testid="ab-match" data-state="off">
        Level matching is off: the louder side will probably sound better.
      </p>
    );
  if (ab.matchStatus === 'error')
    return (
      <p className="pane-hint is-problem" data-testid="ab-match" data-state="error">
        Couldn't measure the levels, so nothing is turned down. ({ab.matchError})
      </p>
    );
  const m = ab.match;
  if (!m || m.key !== matchKey)
    return (
      <p className="pane-hint" data-testid="ab-match" data-state="measuring">
        Measuring how loud A and B are on the simulator…
      </p>
    );
  const louder: AbSide | null = m.trimDb.a < 0 ? 'a' : m.trimDb.b < 0 ? 'b' : null;
  const name = (s: AbSide) => choiceName(s === 'a' ? ab.a : ab.b, snapshots, ab.other);
  return (
    <p
      className="pane-hint"
      data-testid="ab-match"
      data-state="ready"
      data-loud-a={m.loudnessDb.a.toFixed(1)}
      data-loud-b={m.loudnessDb.b.toFixed(1)}
      data-trim-a={m.trimDb.a.toFixed(1)}
      data-trim-b={m.trimDb.b.toFixed(1)}
    >
      Measured on the simulator: A {db(m.loudnessDb.a)}, B {db(m.loudnessDb.b)} (average level).{' '}
      {louder
        ? `${louder.toUpperCase()} (${name(louder)}) is turned down ${Math.abs(m.trimDb[louder]).toFixed(1)} dB so both sound equally loud.`
        : Number.isFinite(m.loudnessDb.a) && Number.isFinite(m.loudnessDb.b)
          ? 'They are already equally loud.'
          : 'One side is silent, so there is nothing to match.'}
    </p>
  );
}

function AbCompare() {
  const ab = useAb();
  const running = usePlayer((s) => s.running);
  const meter = usePlayer((s) => s.meter);
  const matchKey = useLevelMatch();
  const [clips, setClips] = useState<{ a: boolean; b: boolean }>({ a: false, b: false });
  // Latch the clip light of the side that is playing until you reset it.
  useEffect(() => {
    if (ab.on && running && meter?.clipped) setClips((c) => (c[ab.side] ? c : { ...c, [ab.side]: true }));
  }, [meter, ab.on, ab.side, running]);
  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;
  const level = Number.isFinite(peak) ? Math.max(0, Math.min(1, (peak + 60) / 60)) : 0;
  const trim = ab.match?.key === matchKey && ab.matchLevels ? ab.match.trimDb : { a: 0, b: 0 };
  const predicted = ab.match?.key === matchKey ? ab.match.clipped : { a: false, b: false };

  return (
    <section className="snap-col ab-col" aria-label="A/B compare">
      <div className="snap-head">
        <h3>A/B compare</h3>
        <label className="ab-toggle">
          <input
            type="checkbox"
            checked={ab.on}
            onChange={(e) => ab.setOn(e.target.checked)}
            data-testid="ab-on"
          />{' '}
          Compare
        </label>
      </div>
      <div className="ab-choices">
        <ChoiceSelect side="a" />
        <ChoiceSelect side="b" />
      </div>
      <p className="pane-hint" data-testid="ab-play-hint">
        {running
          ? 'Playing. Pick A or B to switch what you hear.'
          : 'Press ▶ Play my pedal at the top, then pick A or B to switch what you hear.'}
      </p>
      <div className="ab-row">
        <div className="segmented" role="group" aria-label="Listen to">
          {(['a', 'b'] as const).map((s) => (
            <button
              key={s}
              type="button"
              className={`seg${ab.on && ab.side === s ? ' is-on' : ''}`}
              aria-pressed={ab.on && ab.side === s}
              onClick={() => {
                ab.setOn(true);
                ab.setSide(s);
              }}
              data-testid={`ab-${s}`}
            >
              {s.toUpperCase()}
              {trim[s] < 0 && <small className="ab-trim"> {trim[s].toFixed(1)} dB</small>}
              <span
                className={`clip-dot${clips[s] ? ' is-clip' : ''}`}
                title={
                  clips[s] ? `${s.toUpperCase()} clipped while you listened (too loud)` : 'No clipping heard'
                }
                data-testid={`ab-clip-${s}`}
                data-clipped={clips[s] ? 'yes' : 'no'}
                data-predicted={predicted[s] ? 'yes' : 'no'}
              />
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setClips({ a: false, b: false })}
          title="Turn the clip lights off again"
        >
          Reset clip lights
        </button>
      </div>
      <div className="out-meter" data-testid="ab-meter">
        <span>Output level{ab.on ? ` (${ab.side.toUpperCase()}, before the level match)` : ''}</span>
        <div
          className={`meter-bar${meter?.clipped ? ' is-clip' : ''}`}
          role="meter"
          aria-label="A/B output level"
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={level}
        >
          <div className="meter-fill" style={{ width: `${level * 100}%` }} />
        </div>
      </div>
      <label className="ab-toggle">
        <input
          type="checkbox"
          checked={ab.matchLevels}
          onChange={(e) => ab.setMatchLevels(e.target.checked)}
          data-testid="ab-match-on"
        />{' '}
        Match levels
      </label>
      {ab.on && <MatchText matchKey={matchKey} />}
    </section>
  );
}

export function SnapshotsPane() {
  return (
    <div className="snapshots-pane">
      <SnapshotList />
      <AbCompare />
    </div>
  );
}
