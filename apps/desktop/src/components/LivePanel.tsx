import { useEffect, useRef, useState } from 'react';
import { getAudioEngine, LiveInputError } from '../services.ts';
import { patchStore } from '../store/index.ts';
import { usePlayer } from '../store/player.ts';
import { useLive } from '../store/live.ts';
import { useUi } from '../store/ui.ts';
import {
  INPUT_LABELS,
  latencyText,
  levelZone,
  LIVE_GAIN_MAX_DB,
  LIVE_GAIN_MIN_DB,
  liveErrorText,
  liveHelpSteps,
  meterPos,
  TARGET_HIGH_DB,
  TARGET_LOW_DB,
  type LiveInputChoice,
} from '../lib/liveInput.ts';

/** The words every live screen shows: feedback through speakers is the one way this can hurt (ears, gear). */
export const HEADPHONES_NOTICE = 'Use headphones: speakers can feed back into the guitar input.';

/**
 * The trim's number box. It keeps its own text while you type and applies it on Enter or when you leave the
 * box, so a half-typed "-" never jumps the level (typing -6 over 0 used to give +6 dB).
 */
export function TrimNumber({ value, onCommit }: { value: number; onCommit: (db: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text.replace('\u2212', '-'));
    if (text.trim() !== '' && Number.isFinite(n)) {
      const db = Math.min(LIVE_GAIN_MAX_DB, Math.max(LIVE_GAIN_MIN_DB, n));
      onCommit(db);
      setText(String(db));
    } else setText(String(value));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      className="live-trim-num"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      aria-label="Level trim value in dB"
      title={`From ${LIVE_GAIN_MIN_DB} to +${LIVE_GAIN_MAX_DB} dB. Press Enter to apply.`}
      data-testid="live-trim-num"
    />
  );
}

/**
 * "Look again": list the audio inputs. Only ever called from a click (choosing Live guitar, or the button),
 * because listing can show the operating system's permission question.
 */
export async function lookForInputs(): Promise<void> {
  const live = useLive.getState();
  if (live.listing) return;
  useLive.setState({ listing: true });
  try {
    const h = await getAudioEngine(patchStore.getState().graph.globals.sampleRate);
    const list = await h.engine.listInputs();
    useLive.getState().setDevices(list);
    useLive.setState((s) => ({
      // A fresh look also reopens the picked device (e.g. plugged back in after it was lost).
      attempt: s.attempt + 1,
      error: list.length === 0 ? { code: 'no-inputs' } : null,
    }));
  } catch (e) {
    useLive.setState({
      error:
        e instanceof LiveInputError
          ? { code: e.code, detail: e.message }
          : { code: 'unknown', detail: e instanceof Error ? e.message : String(e) },
    });
  } finally {
    useLive.setState({ listing: false });
  }
}

/** The loudest reading over the last `ms`, so the number can be read while the bar moves. */
function useHeld(value: number, ms = 1000): number {
  const hist = useRef<Array<{ t: number; v: number }>>([]);
  const now = performance.now();
  hist.current = [...hist.current.filter((h) => now - h.t < ms), { t: now, v: value }];
  return Math.max(...hist.current.map((h) => h.v));
}

const fmtDb = (db: number) =>
  Number.isFinite(db) ? `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db).toFixed(1)} dB` : '−∞ dB';

function InputMeter() {
  const meter = useLive((s) => s.meter);
  const clip = useLive((s) => s.clipLatched);
  const input = useLive((s) => s.settings.input);
  const running = usePlayer((s) => s.running);
  const playing = running && meter !== null;
  const [l, r] = meter ? meter.peakDb : [-Infinity, -Infinity];
  const peak = Math.max(l, r);
  const held = useHeld(playing ? peak : -Infinity);
  const zone = levelZone(held);
  const bars: Array<{ label: string; db: number }> =
    input === 'stereo'
      ? [
          { label: 'Input 1 → left', db: l },
          { label: 'Input 2 → right', db: r },
        ]
      : [{ label: '', db: peak }];
  const attr = (db: number) => (Number.isFinite(db) ? db.toFixed(2) : '-inf');
  return (
    <div
      className="live-meter"
      data-testid="live-meter"
      data-peak-l={playing ? attr(l) : '-inf'}
      data-peak-r={playing ? attr(r) : '-inf'}
      data-clipped={meter?.clipped ? 'true' : 'false'}
    >
      <div className="live-meter-head">
        <span className="live-label">Guitar level</span>
        <span className="live-meter-num" data-testid="live-meter-num">
          {playing ? fmtDb(held) : '—'}
        </span>
        <button
          type="button"
          className={`live-clip${clip ? ' is-on' : ''}`}
          onClick={() => useLive.getState().resetClip()}
          aria-pressed={clip}
          aria-label={clip ? 'Too loud: the input clipped. Click to reset the light.' : 'Clip light: off'}
          title={
            clip
              ? 'The input got too loud (clipped) at some point. Turn the gain knob on your interface down, then click to reset.'
              : 'Lights up and stays lit if your guitar ever gets too loud (clips).'
          }
          data-testid="live-clip"
          data-latched={clip ? 'true' : 'false'}
        >
          Clip
        </button>
      </div>
      {bars.map((b) => (
        <div key={b.label} className="live-bar-row">
          {b.label && <span className="live-bar-label">{b.label}</span>}
          <div
            className={`live-bar zone-${levelZone(b.db)}`}
            role="meter"
            aria-label={b.label ? `Guitar level, ${b.label}` : 'Guitar level'}
            aria-valuemin={-60}
            aria-valuemax={0}
            aria-valuenow={playing && Number.isFinite(b.db) ? Math.max(-60, Math.min(0, b.db)) : -60}
          >
            <div
              className="live-target"
              style={{
                left: `${meterPos(TARGET_LOW_DB) * 100}%`,
                width: `${(meterPos(TARGET_HIGH_DB) - meterPos(TARGET_LOW_DB)) * 100}%`,
              }}
              title="Aim the loudest notes here (about −12 dB)"
            />
            <div className="live-fill" style={{ width: `${(playing ? meterPos(b.db) : 0) * 100}%` }} />
          </div>
        </div>
      ))}
      <div className="live-scale" aria-hidden="true">
        {[-48, -36, -24, -12, -6, 0].map((db) => (
          <span key={db} style={{ left: `${meterPos(db) * 100}%` }}>
            {db === 0 ? '0' : `−${-db}`}
          </span>
        ))}
      </div>
      <p className={`live-zone-hint zone-${playing ? zone : 'idle'}`} data-testid="live-zone-hint">
        {!running
          ? 'Press ▶ Play my pedal to see your guitar’s level.'
          : !playing
            ? 'Waiting for sound from the interface…'
            : zone === 'low'
              ? 'Quiet. Play hard and turn the gain knob on your interface up until the loudest notes reach the green zone.'
              : zone === 'good'
                ? 'Good level.'
                : 'Loud. Fine if it never clips, but turning the interface down a little leaves room.'}
      </p>
    </div>
  );
}

function Problem() {
  const error = useLive((s) => s.error);
  if (!error) return null;
  const p = liveErrorText(error.code, undefined, error.code === 'unknown' ? error.detail : '');
  return (
    <div className="live-problem" role="alert" data-testid="live-error" data-code={error.code}>
      <strong>{p.text}</strong> <span>{p.next}</span>
    </div>
  );
}

/**
 * Live guitar: pick the audio interface and its input, set the level, see the delay. Shown under "Play my
 * pedal" while "What goes in" is Live guitar; "Done" folds it to a one-line strip that keeps the headphones
 * notice in view.
 */
export function LivePanel() {
  const open = useLive((s) => s.open);
  const settings = useLive((s) => s.settings);
  const devices = useLive((s) => s.devices);
  const listing = useLive((s) => s.listing);
  const mono = useLive((s) => s.monoDevice);
  const latency = useLive((s) => s.latency);
  const error = useLive((s) => s.error);
  const running = usePlayer((s) => s.running);
  const learn = useUi((s) => s.learnMode === 'beginner');
  const [help, setHelp] = useState(false);
  const live = useLive.getState();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useLive.getState().setOpen(false);
    };
    // A click anywhere else (the canvas, a block) folds the panel, so it never sits in the way of editing.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && !t.closest('.live-panel, .play-controls')) useLive.getState().setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);

  if (!open)
    return (
      <div className="live-strip" role="region" aria-label="Live guitar" data-testid="live-strip">
        <span className="live-headphones" data-testid="live-headphones">
          {HEADPHONES_NOTICE}
        </span>
        {error && (
          <span className="live-strip-problem" data-testid="live-strip-problem">
            Problem with your guitar input.
          </span>
        )}
        <button
          type="button"
          className="btn btn-small"
          onClick={() => live.setOpen(true)}
          data-testid="live-open"
        >
          Guitar settings
        </button>
      </div>
    );

  const picked = devices?.some((d) => d.deviceId === settings.deviceId && d.deviceId !== '');
  const lat = latencyText(latency);
  return (
    <div
      className={`live-panel${help ? ' has-help' : ''}`}
      role="dialog"
      aria-modal="false"
      aria-labelledby="live-title"
      data-testid="live-panel"
    >
      {/* The setup steps open beside the controls, not under them, so the panel fits without scrolling. */}
      <div className="live-main">
        <div className="live-panel-head">
          <h2 id="live-title">Live guitar</h2>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => live.setOpen(false)}
            title="Fold this away (Esc). The guitar keeps playing."
            data-testid="live-done"
          >
            Done
          </button>
        </div>
        {learn && (
          <p className="live-learn" data-testid="live-learn">
            Plug your guitar into an audio interface and you hear your own playing through the pedal you
            built, as the chip would play it.
          </p>
        )}
        <p className="live-headphones is-big" data-testid="live-headphones">
          {HEADPHONES_NOTICE}
        </p>

        <div className="live-row">
          <label htmlFor="live-device" className="live-label">
            Audio interface
          </label>
          <div className="live-device-row">
            <select
              id="live-device"
              value={picked ? settings.deviceId : ''}
              onChange={(e) => {
                const d = devices?.find((x) => x.deviceId === e.target.value);
                if (d) live.setDevice(d.deviceId, d.label);
              }}
              data-testid="live-device"
              disabled={!devices || devices.length === 0}
            >
              <option value="" disabled>
                {!devices
                  ? listing
                    ? 'Looking…'
                    : 'Press Look again'
                  : settings.label && !picked
                    ? `${settings.label} (not connected)`
                    : 'Pick your interface…'}
              </option>
              {devices
                ?.filter((d) => d.deviceId !== '')
                .map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Audio input ${i + 1}`}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => void lookForInputs()}
              disabled={listing}
              title="List the audio inputs again (after plugging an interface in, or allowing access)."
              data-testid="live-look-again"
            >
              {listing ? 'Looking…' : 'Look again'}
            </button>
          </div>
        </div>

        <fieldset className="live-row live-inputs">
          <legend className="live-label">Guitar is plugged into:</legend>
          {(['1', '2', 'stereo'] as const).map((k) => {
            const v: LiveInputChoice = k === 'stereo' ? 'stereo' : (Number(k) as 1 | 2);
            return (
              <label key={k} className={`live-seg${settings.input === v ? ' is-on' : ''}`}>
                <input
                  type="radio"
                  name="live-input"
                  checked={settings.input === v}
                  onChange={() => live.setInput(v)}
                  data-testid={`live-input-${k}`}
                />
                {INPUT_LABELS[k]}
              </label>
            );
          })}
        </fieldset>
        {mono && (
          <p className="live-note" data-testid="live-mono">
            This interface sends the app only one channel, so that one channel feeds both of the pedal’s
            inputs whichever input you pick.
          </p>
        )}

        <div className="live-row">
          <label htmlFor="live-trim" className="live-label">
            Level trim
          </label>
          <div className="live-trim-row">
            <input
              id="live-trim"
              type="range"
              min={LIVE_GAIN_MIN_DB}
              max={LIVE_GAIN_MAX_DB}
              step={0.5}
              value={settings.gainDb}
              onChange={(e) => live.setGainDb(Number(e.target.value))}
              onDoubleClick={() => live.setGainDb(0)}
              data-testid="live-trim"
              title="Small corrections only: set the level with the gain knob on your interface. Double-click for 0 dB."
            />
            <TrimNumber value={settings.gainDb} onCommit={(db) => live.setGainDb(db)} />
            <span className="live-unit">dB</span>
          </div>
          <p className="live-note">
            Set the level with the gain knob on your interface; use this for small fixes.
          </p>
        </div>

        <InputMeter />

        <p className="live-latency" title={running ? lat.detail : undefined} data-testid="live-latency">
          {running ? lat.text : 'Delay: shown while playing'}
          {running && <span className="live-note"> {lat.detail}</span>}
        </p>

        <Problem />

        <button
          type="button"
          className="btn btn-small live-help-btn"
          aria-expanded={help}
          onClick={() => setHelp(!help)}
          data-testid="live-help"
        >
          {help ? 'Hide setup steps' : 'How to set it up'}
        </button>
      </div>
      {help && (
        <ol className="live-help" data-testid="live-help-steps">
          {liveHelpSteps().map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
