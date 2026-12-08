import { useEffect, useRef, useState } from 'react';
import type { AudioEngine } from '@fxstudio/contracts';
import { SOURCE_OPTIONS, sourceFor } from '../lib/sources.ts';
import { getAudioEngine, simImage, type CompileResult, type SimEngineHandle } from '../services.ts';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { compileCached, usePatch } from '../store/index.ts';
import { useAb } from '../store/ab.ts';
import { useUi } from '../store/ui.ts';
import { lessonStore } from '../lessons/index.ts';
import { useAbTrim, usePlayedGraph } from './TransportPane.tsx';

/** Wait this long after the last edit before reloading the program, so dragging a slider doesn't flood it. */
export const RELOAD_DEBOUNCE_MS = 150;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * "Play my pedal": the one main play control. It lives in the top bar, so it is there whatever tab or screen
 * is open, with the sound going in ("What goes in") and the output level next to it. It runs the patch (or,
 * with A/B on, the side being listened to) on the simulated chip. The virtual pedal and the details stay in
 * the Simulator tab.
 */
export function PlayControls() {
  const played = usePlayedGraph();
  const compiled = compileCached(played);
  const sampleRate = usePatch((s) => s.graph.globals.sampleRate);
  const [handle, setHandle] = useState<SimEngineHandle | null>(null);
  const engine: AudioEngine | null = handle?.engine ?? null;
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

  useEffect(() => engine?.onUserOutputs((l) => useControls.getState().setLeds(l)), [engine]);
  useEffect(() => engine?.onMeter(setMeter), [engine]);
  useEffect(() => engine?.setControls(controls), [engine, controls]);
  useEffect(() => {
    handle?.setTrimDb(running ? trimDb : 0);
    usePlayer.setState({ trimDb: running ? trimDb : 0 });
  }, [handle, running, trimDb]);
  useEffect(() => usePlayer.setState({ engineRate: handle ? handle.sampleRate : null }), [handle]);

  /** The source last sent to which engine, so the same clip isn't re-rendered and restarted for nothing. */
  const applied = useRef<{ e: AudioEngine; key: string } | null>(null);
  const setSourceOn = async (e: AudioEngine, key: string, force = false) => {
    if (!force && applied.current?.e === e && applied.current.key === key) return;
    applied.current = { e, key };
    try {
      await e.setSource(sourceFor(key));
    } catch (err) {
      setError(`The simulator couldn't play that sound. (${errText(err)})`);
    }
  };

  const loaded = useRef<string | null>(null);
  /**
   * Load the program (or silence, if the simulator can't run it) and remember what is playing. Edits that
   * don't change the program (moving a block, renaming) don't reload, so echoes and reverb tails keep going.
   */
  const loadInto = async (e: AudioEngine, r: CompileResult, force = false) => {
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
  useEffect(() => {
    if (!engine || !running) return;
    const t = setTimeout(() => void loadInto(engine, latest.current), RELOAD_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [engine, running, compiled, override]);

  /** Get the engine for the patch's sample rate (a new AudioContext if the rate changed), load and start. */
  const startAt = async (rate: number) => {
    usePlayer.getState().claim('patch');
    const h = await getAudioEngine(rate);
    setHandle(h);
    const e = h.engine;
    e.setControls(useControls.getState().controls);
    e.setMonitor('wet');
    await loadInto(e, latest.current, true);
    await setSourceOn(e, usePlayer.getState().sourceKey, true);
    await e.start();
    setRunning(true);
  };

  // A block preview took the engine: the patch is no longer playing.
  const owner = usePlayer((s) => s.owner);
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
      startAt(sampleRate).catch((err: unknown) =>
        setError(`The simulator couldn't switch to ${sampleRate} Hz on this computer. (${errText(err)})`),
      );
    } else {
      // Not playing: close the old context now; the next Play makes one at the new rate.
      void getAudioEngine(sampleRate).then(setHandle);
    }
  }, [handle, sampleRate]);

  const play = async () => {
    try {
      await startAt(sampleRate);
      lessonStore.getState().markAuditioned();
    } catch (err) {
      setError(`The simulator couldn't start sound on this computer. (${errText(err)})`);
    }
  };
  const stop = async () => {
    await engine?.stop();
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

  // A new source (picked here or by a lesson step) is heard straight away while playing.
  useEffect(() => {
    if (engine && running) void setSourceOn(engine, source);
  }, [engine, running, source]);

  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;
  const level = Number.isFinite(peak) ? Math.max(0, Math.min(1, (peak + 60) / 60)) : 0;
  const problem = !!error || !compiled.sim.ok;
  const rms = meter ? Math.max(...meter.rmsDb) : -Infinity;

  return (
    <div className="play-controls" role="group" aria-label="Play my pedal" data-tour="play-controls">
      <button
        type="button"
        className={`btn btn-primary play${running ? ' is-on' : ''}`}
        onClick={running ? stop : play}
        aria-pressed={running}
        title={
          running
            ? 'Stop the sound.'
            : 'Hear your whole pedal, as the FXCore chip would play it, with the sound picked next to this button.'
        }
        data-testid="play"
        data-tour="transport.play"
      >
        {running ? '■ Stop' : '▶ Play my pedal'}
      </button>
      <label className="play-source" title="What goes in: the sound played into your pedal">
        <span>What goes in</span>
        <select
          value={source}
          onChange={(e) => usePlayer.getState().setSourceKey(e.target.value)}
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
      {problem && (
        <button
          type="button"
          className="btn btn-small play-problem"
          onClick={() => useUi.getState().setDockTab('sim')}
          title={error ?? (compiled.sim.ok ? undefined : compiled.sim.message)}
          data-testid="play-problem"
        >
          Why no sound?
        </button>
      )}
    </div>
  );
}
