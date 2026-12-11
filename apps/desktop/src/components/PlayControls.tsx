import { useEffect, useRef, useState } from 'react';
import type { AudioSource } from '@fxstudio/contracts';
import { SOURCE_OPTIONS, sourceFor } from '../lib/sources.ts';
import { isLiveKey, LIVE_SOURCE_KEY, liveSource } from '../lib/liveInput.ts';
import {
  getAudioEngine,
  LiveInputError,
  simImage,
  type CompileResult,
  type LiveAudioEngine,
  type SimEngineHandle,
} from '../services.ts';
import { useLive } from '../store/live.ts';
import { LivePanel, lookForInputs } from './LivePanel.tsx';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { compileCached } from '../store/index.ts';
import { useAb } from '../store/ab.ts';
import { useUi } from '../store/ui.ts';
import { lessonStore } from '../lessons/index.ts';
import { useAbTrim, usePlayedGraph, usePressSwitches } from './TransportPane.tsx';

/** Wait this long after the last edit before reloading the program, so dragging a slider doesn't flood it. */
export const RELOAD_DEBOUNCE_MS = 150;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const SILENCE: AudioSource = { kind: 'test', signal: 'silence' };

/**
 * What is really sent to the engine for the picked source. For Live guitar it includes the device, input and
 * trim (and the "Look again" count, so the same device can be opened afresh), so any change is applied.
 */
function sourceKeyNow(): string {
  const key = usePlayer.getState().sourceKey;
  if (!isLiveKey(key)) return key;
  const { settings: s, attempt } = useLive.getState();
  return `live|${s.deviceId}|${s.input}|${s.gainDb}|${attempt}`;
}

/**
 * "Play my pedal": the one main play control. It lives in the top bar, so it is there whatever tab or screen
 * is open, with the sound going in ("What goes in") and the output level next to it. It runs the patch (or,
 * with A/B on, the side being listened to) on the simulated chip. The virtual pedal and the details stay in
 * the Simulator tab.
 */
export function PlayControls() {
  const played = usePlayedGraph();
  const compiled = compileCached(played);
  // The rate of what is played: with A/B on, a side can be another patch file made for a different rate.
  const sampleRate = played.globals.sampleRate;
  const [handle, setHandle] = useState<SimEngineHandle | null>(null);
  const engine: LiveAudioEngine | null = handle?.engine ?? null;
  const running = usePlayer((s) => s.running);
  const setRunning = (r: boolean) => usePlayer.setState({ running: r });
  // What goes in: shared with lessons, whose `play` steps pick a built-in clip.
  const source = usePlayer((s) => s.sourceKey);
  const override = usePlayer((s) => s.override);
  const controls = useControls((s) => s.controls);
  const meter = usePlayer((s) => s.meter);
  const error = usePlayer((s) => s.error);
  const setError = (e: string | null) => usePlayer.setState({ error: e });
  const setMeter = (m: typeof meter) => usePlayer.setState({ meter: m });
  const latest = useRef(compiled);
  latest.current = compiled;
  const matchKey = useAb((s) => s.match?.key ?? null);
  const trimDb = useAbTrim(matchKey);

  // A switch that just became a press button (ADR-029) starts up: a latch left on would read as held down, and
  // the program would see a press when it reloads. Lives here, not in the Simulator tab, as this is always shown.
  const press = usePressSwitches();
  useEffect(() => {
    const ctl = useControls.getState();
    for (const i of press) if (ctl.controls.switches[i]) ctl.setSwitch(i, false);
  }, [press]);
  useEffect(() => engine?.onUserOutputs((l) => useControls.getState().setLeds(l)), [engine]);
  useEffect(() => engine?.onMeter(setMeter), [engine]);
  // Only while the patch owns the engine: a block's "Preview" plays with its own fixed controls.
  const owner = usePlayer((s) => s.owner);
  useEffect(() => {
    if (owner === 'patch') engine?.setControls(controls);
  }, [engine, controls, owner]);
  // The A/B trim belongs to a program: it changes only once that side's program is the one loaded, so the old
  // side never plays (for a moment) with the new side's trim.
  const loadedDigest = usePlayer((s) => s.loadedDigest);
  const wantDigest = (override ?? simImage(compiled)).digest;
  const trimNow = useRef(0);
  useEffect(() => {
    if (!running) trimNow.current = 0;
    else if (loadedDigest === wantDigest) trimNow.current = trimDb;
    handle?.setTrimDb(trimNow.current);
    usePlayer.setState({ trimDb: trimNow.current });
  }, [handle, running, trimDb, loadedDigest, wantDigest]);
  useEffect(() => usePlayer.setState({ engineRate: handle ? handle.sampleRate : null }), [handle]);

  /** The source last sent to which engine, so the same clip isn't re-rendered and restarted for nothing. */
  const applied = useRef<{ e: LiveAudioEngine; key: string } | null>(null);
  const setSourceOn = async (e: LiveAudioEngine, force = false) => {
    const key = sourceKeyNow();
    if (!force && applied.current?.e === e && applied.current.key === key) return;
    applied.current = { e, key };
    const pick = usePlayer.getState().sourceKey;
    if (!isLiveKey(pick)) {
      try {
        await e.setSource(sourceFor(pick));
      } catch (err) {
        setError(`The simulator couldn't play that sound. (${errText(err)})`);
      }
      return;
    }
    // Live guitar: nothing is opened until an interface is picked (the system default could be a webcam mic).
    const settings = useLive.getState().settings;
    if (!settings.deviceId) {
      useLive.setState({ error: { code: 'no-device' }, open: true });
      await e.setSource(SILENCE).catch(() => undefined);
      return;
    }
    try {
      await e.setSource(liveSource(settings));
      if (applied.current?.key !== key) return; // a newer pick is on its way
      useLive.setState((s) => ({
        monoDevice: e.liveInputInfo()?.monoDevice ?? false,
        error: s.error?.code === 'no-inputs' ? s.error : null,
      }));
    } catch (err) {
      if (applied.current?.key !== key) return;
      useLive.setState({
        error:
          err instanceof LiveInputError
            ? { code: err.code, detail: err.message }
            : { code: 'unknown', detail: errText(err) },
        open: true,
      });
    }
  };

  const loaded = useRef<string | null>(null);
  /**
   * Load the program (or silence, if the simulator can't run it) and remember what is playing. Edits that
   * don't change the program (moving a block, renaming) don't reload, so echoes and reverb tails keep going.
   */
  const loadInto = async (e: LiveAudioEngine, r: CompileResult, force = false) => {
    const image = usePlayer.getState().override ?? simImage(r);
    if (!force && image.digest === loaded.current) return;
    try {
      await e.load(image);
      loaded.current = image.digest;
      usePlayer.setState({ loadedDigest: image.digest, error: null });
    } catch (err) {
      setError(`The simulator couldn't load this program, so it plays nothing. (${errText(err)})`);
    }
  };

  // Reload the program while playing, so every change is heard straight away. Audio keeps running.
  // Switching A/B sides is one click, not a drag: load the other side at once.
  const abSide = useAb((s) => (s.on ? s.side : null));
  const lastSide = useRef(abSide);
  useEffect(() => {
    if (!engine || !running) return;
    const sideChanged = lastSide.current !== abSide;
    lastSide.current = abSide;
    const t = setTimeout(() => void loadInto(engine, latest.current), sideChanged ? 0 : RELOAD_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [engine, running, compiled, override, abSide]);

  /** Get the engine for the patch's sample rate (a new AudioContext if the rate changed), load and start. */
  const startAt = async (rate: number) => {
    usePlayer.getState().claim('patch');
    const h = await getAudioEngine(rate);
    setHandle(h);
    const e = h.engine;
    e.setControls(useControls.getState().controls);
    e.setMonitor('wet');
    await loadInto(e, latest.current, true);
    await setSourceOn(e, true);
    await e.start();
    setRunning(true);
  };

  // A block preview took the engine: the patch is no longer playing.
  useEffect(() => {
    if (running && owner !== 'patch') {
      setRunning(false);
      setMeter(null);
    }
  }, [owner, running]);

  // The AudioContext's rate is fixed when it is made: when the patch's sample rate changes, rebuild it.
  const runningRef = useRef(running);
  runningRef.current = running;
  useEffect(() => {
    if (!handle || handle.sampleRate === sampleRate) return;
    if (runningRef.current) {
      startAt(sampleRate).catch((err: unknown) => {
        // The old engine is closed and no new one runs: show stopped, not playing on a dead engine.
        setHandle(null);
        usePlayer.getState().release('patch');
        setRunning(false);
        setMeter(null);
        setError(`The simulator couldn't switch to ${sampleRate} Hz on this computer. (${errText(err)})`);
      });
    } else {
      // Not playing: close the old context now; the next Play makes one at the new rate.
      getAudioEngine(sampleRate)
        .then(setHandle)
        .catch((err: unknown) => {
          setHandle(null);
          setError(`The simulator couldn't switch to ${sampleRate} Hz on this computer. (${errText(err)})`);
        });
    }
  }, [handle, sampleRate]);

  const play = async () => {
    if (isLiveKey(usePlayer.getState().sourceKey) && !useLive.getState().settings.deviceId) {
      // Nothing to listen to yet: show the picker (listing needs this click).
      useLive.setState({ open: true, error: { code: 'no-device' } });
      if (!useLive.getState().devices) void lookForInputs();
      return;
    }
    try {
      await startAt(sampleRate);
      lessonStore.getState().markAuditioned();
    } catch (err) {
      usePlayer.getState().release('patch');
      setError(`The simulator couldn't start sound on this computer. (${errText(err)})`);
    }
  };
  const stop = async () => {
    await engine?.stop();
    if (engine && applied.current && isLiveKey(usePlayer.getState().sourceKey)) {
      // Stop lets go of the interface (the engine keeps a live stream open until the source changes).
      applied.current = null;
      await engine.setSource(SILENCE).catch(() => undefined);
    }
    useLive.setState({ meter: null, latency: null });
    usePlayer.getState().release('patch');
    setRunning(false);
    setMeter(null);
    useControls.getState().setLeds([false, false]);
  };
  // Other panels (Snapshots & A/B) start and stop the same transport.
  const playRef = useRef(play);
  playRef.current = play;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    usePlayer.setState({ play: () => playRef.current(), stop: () => stopRef.current() });
    return () => usePlayer.setState({ play: null, stop: null });
  }, []);

  // A new source (picked here or by a lesson step), or a new live device/input/trim, is heard straight away.
  const liveSettings = useLive((s) => s.settings);
  const attempt = useLive((s) => s.attempt);
  useEffect(() => {
    if (engine && running) void setSourceOn(engine);
  }, [engine, running, source, liveSettings, attempt]);

  // Live guitar: the input meter, the unplug event, and the delay (the engine knows it only once running).
  useEffect(() => engine?.onInputMeter((m) => useLive.getState().onMeter(m)), [engine]);
  useEffect(
    () =>
      engine?.onLiveInputLost(() => {
        // Close the dead stream, so picking the same interface again really reopens it.
        applied.current = { e: engine, key: 'lost' };
        useLive.setState({ error: { code: 'lost' }, open: true, meter: null, latency: null });
        void engine.setSource(SILENCE).catch(() => undefined);
      }),
    [engine],
  );
  const isLive = isLiveKey(source);
  useEffect(() => {
    if (!engine || !running || !isLive) {
      useLive.setState({ meter: null, latency: null });
      return;
    }
    const poll = () => useLive.setState({ latency: engine.latencyMs() });
    const first = setTimeout(poll, 300);
    const t = setInterval(poll, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [engine, running, isLive]);

  const pickSource = (key: string) => {
    usePlayer.getState().setSourceKey(key);
    if (isLiveKey(key)) {
      useLive.getState().setOpen(true);
      // Choosing Live guitar is the click that may show the system's permission question.
      void lookForInputs();
    }
  };

  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;
  const level = Number.isFinite(peak) ? Math.max(0, Math.min(1, (peak + 60) / 60)) : 0;
  const liveProblem = useLive((s) => isLive && !!s.error && !s.open);
  const problem = !!error || !compiled.sim.ok || liveProblem;
  const rms = meter ? Math.max(...meter.rmsDb) : -Infinity;

  return (
    <div
      className={`play-controls${isLive ? ' is-live' : ''}`}
      role="group"
      aria-label="Play my pedal"
      data-tour="play-controls"
    >
      <button
        type="button"
        className={`btn btn-primary play${running ? ' is-on' : ''}`}
        onClick={running ? stop : play}
        aria-pressed={running}
        aria-label={running ? 'Stop' : 'Play my pedal'}
        title={
          running
            ? 'Stop the sound.'
            : 'Hear your whole pedal, as the FXCore chip would play it, with the sound picked next to this button.'
        }
        data-testid="play"
        data-tour="transport.play"
      >
        {running ? (
          '■ Stop'
        ) : (
          <>
            ▶ Play<span className="tb-long"> my pedal</span>
          </>
        )}
      </button>
      <label className="play-source" title="What goes in: the sound played into your pedal">
        <span>What goes in</span>
        <select
          value={source}
          onChange={(e) => pickSource(e.target.value)}
          data-testid="source"
          aria-label="What goes in"
        >
          {(['Recordings', 'Test sounds'] as const).map((g) => (
            <optgroup key={g} label={g}>
              {SOURCE_OPTIONS.filter((o) => o.group === g).map((o) => (
                <option key={o.key} value={o.key} title={o.hint}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="Your guitar">
            <option
              value={LIVE_SOURCE_KEY}
              title="Play your own guitar through your pedal, from an audio interface."
            >
              Live guitar
            </option>
          </optgroup>
        </select>
      </label>
      <div
        className="out-meter"
        title="How loud your pedal's output is. Red means clipping (too loud)."
        data-testid="out-meter"
        data-peak-db={Number.isFinite(peak) ? peak.toFixed(1) : '-inf'}
        data-rms-db={Number.isFinite(rms) ? rms.toFixed(1) : '-inf'}
      >
        <span className="sr-only">Level</span>
        <div
          className={`meter-bar${meter?.clipped ? ' is-clip' : ''}`}
          role="meter"
          aria-label="Output level"
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={level}
        >
          <div className="meter-fill" style={{ width: `${level * 100}%` }} />
        </div>
      </div>
      {!controls.enabled && (
        <button
          type="button"
          className="btn btn-small bypassed-badge"
          onClick={() => useControls.getState().setEnabled(true)}
          title="Whole pedal is Off (bypassed): you hear your sound with no effect. Click to turn the pedal back on."
          data-testid="bypassed"
        >
          Bypassed
        </button>
      )}
      {isLive && <LivePanel />}
      {problem && (
        <button
          type="button"
          className="btn btn-small play-problem"
          onClick={() =>
            liveProblem ? useLive.getState().setOpen(true) : useUi.getState().setDockTab('sim')
          }
          title={
            error ??
            (compiled.sim.ok
              ? liveProblem
                ? 'There is a problem with your guitar input.'
                : undefined
              : compiled.sim.message)
          }
          data-testid="play-problem"
        >
          Why no sound?
        </button>
      )}
    </div>
  );
}
