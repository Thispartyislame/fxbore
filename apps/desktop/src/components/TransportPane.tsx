import { useEffect, useRef, useState } from 'react';
import type { AudioEngine, ControlState, Meter } from '@fxstudio/contracts';
import { SOURCE_OPTIONS, sourceFor } from '../lib/sources.ts';
import { getAudioEngine, simImage, type CompileResult, type SimEngineHandle } from '../services.ts';
import { usePlayer } from '../store/player.ts';
import { useCompiled, usePatch } from '../store/index.ts';
import { Knob } from './Knob.tsx';
import { lessonStore } from '../lessons/index.ts';

/** Wait this long after the last edit before reloading the program, so dragging a slider doesn't flood it. */
export const RELOAD_DEBOUNCE_MS = 150;

export const initialControls = (): ControlState => ({
  pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  switches: [false, false, false, false, false],
  tap: false,
  enabled: true,
});

function statusText(running: boolean, compiled: CompileResult, error: string | null): string {
  if (error) return error;
  if (!compiled.sim.ok) return compiled.sim.message;
  return running
    ? 'Playing: your patch is running on a simulated FXCore chip.'
    : 'Press Play to hear your patch run on a simulated FXCore chip.';
}

export function TransportPane() {
  const compiled = useCompiled();
  const sampleRate = usePatch((s) => s.graph.globals.sampleRate);
  const [handle, setHandle] = useState<SimEngineHandle | null>(null);
  const engine: AudioEngine | null = handle?.engine ?? null;
  const [running, setRunning] = useState(false);
  // What goes in: shared with lessons, whose `play` steps pick a built-in clip.
  const source = usePlayer((s) => s.sourceKey);
  const [controls, setControls] = useState<ControlState>(initialControls);
  const [leds, setLeds] = useState<[boolean, boolean]>([false, false]);
  const [meter, setMeter] = useState<Meter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedDigest, setLoadedDigest] = useState<string | null>(null);
  const latest = useRef(compiled);
  latest.current = compiled;

  useEffect(() => engine?.onUserOutputs(setLeds), [engine]);
  useEffect(() => engine?.onMeter(setMeter), [engine]);
  useEffect(() => engine?.setControls(controls), [engine, controls]);

  /** The source last sent to which engine, so the same clip isn't re-rendered and restarted for nothing. */
  const applied = useRef<{ e: AudioEngine; key: string } | null>(null);
  const setSourceOn = async (e: AudioEngine, key: string, force = false) => {
    if (!force && applied.current?.e === e && applied.current.key === key) return;
    applied.current = { e, key };
    try {
      await e.setSource(sourceFor(key));
    } catch (err) {
      setError(
        `The simulator couldn't play that sound. (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };

  const loaded = useRef<string | null>(null);
  /**
   * Load the program (or silence, if the simulator can't run it) and remember what is playing. Edits that
   * don't change the program (moving a block, renaming) don't reload, so echoes and reverb tails keep going.
   */
  const loadInto = async (e: AudioEngine, r: CompileResult, force = false) => {
    const image = simImage(r);
    if (!force && image.digest === loaded.current) return;
    try {
      await e.load(image);
      loaded.current = image.digest;
      setLoadedDigest(image.digest);
      setError(null);
    } catch (err) {
      setError(
        `The simulator couldn't load this program, so it plays nothing. (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };

  // Reload the program while playing, so every change is heard straight away. Audio keeps running.
  useEffect(() => {
    if (!engine || !running) return;
    const t = setTimeout(() => void loadInto(engine, latest.current), RELOAD_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [engine, running, compiled]);

  /** Get the engine for the patch's sample rate (a new AudioContext if the rate changed), load and start. */
  const startAt = async (rate: number) => {
    usePlayer.getState().claim('patch');
    const h = await getAudioEngine(rate);
    setHandle(h);
    const e = h.engine;
    e.setControls(controls);
    e.setMonitor('wet');
    await loadInto(e, latest.current, true);
    await setSourceOn(e, source, true);
    await e.start();
    setRunning(true);
  };

  // A "Hear it" demo took the engine: the patch is no longer playing.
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
        setError(
          `The simulator couldn't switch to ${sampleRate} Hz on this computer. (${err instanceof Error ? err.message : String(err)})`,
        ),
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
      setError(
        `The simulator couldn't start sound on this computer. (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };
  const stop = async () => {
    await engine?.stop();
    usePlayer.getState().release('patch');
    setRunning(false);
    setMeter(null);
  };
  const pickSource = (k: string) => usePlayer.getState().setSourceKey(k);
  // A new source (picked here or by a lesson step) is heard straight away while playing.
  useEffect(() => {
    if (engine && running) void setSourceOn(engine, source);
  }, [engine, running, source]);
  const patch = (p: Partial<ControlState>) => setControls((c) => ({ ...c, ...p }));
  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;
  const level = Number.isFinite(peak) ? Math.max(0, Math.min(1, (peak + 60) / 60)) : 0;
  const problem = !!error || !compiled.sim.ok;

  return (
    <div className="transport" data-tour="transport">
      <div className="transport-main">
        <button
          type="button"
          className={`btn btn-primary play${running ? ' is-on' : ''}`}
          onClick={running ? stop : play}
          aria-pressed={running}
          data-testid="play"
          data-tour="transport.play"
        >
          {running ? '■ Stop' : '▶ Play'}
        </button>
        <label className="field">
          <span>What goes in</span>
          <select value={source} onChange={(e) => pickSource(e.target.value)} data-testid="source">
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
          title="How loud the output is. Red means clipping (too loud)."
          data-testid="out-meter"
          data-peak-db={Number.isFinite(peak) ? peak.toFixed(1) : '-inf'}
        >
          <span>Level</span>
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
        <p
          className={`pane-hint transport-hint${problem ? ' is-problem' : ''}`}
          role="status"
          data-testid="sim-status"
          data-sim={error ? 'error' : compiled.sim.ok ? 'ok' : compiled.sim.reason}
          data-loaded={running ? (loadedDigest ?? '') : ''}
          data-rate={handle ? String(handle.sampleRate) : ''}
          title={!error && !compiled.sim.ok ? compiled.sim.detail : undefined}
        >
          {statusText(running, compiled, error)}
        </p>
      </div>

      <div className="pedal" aria-label="Virtual pedal">
        <div className="pedal-knobs">
          {controls.pots.map((v, i) => (
            <Knob
              key={i}
              label={`Knob ${i + 1}`}
              value={v}
              testId={`knob-${i}`}
              onChange={(nv) => {
                const pots = [...controls.pots] as ControlState['pots'];
                pots[i] = nv;
                patch({ pots });
              }}
            />
          ))}
        </div>
        <div className="pedal-row">
          <div className="pedal-switches" role="group" aria-label="Switches">
            {controls.switches.map((on, i) => (
              <button
                key={i}
                type="button"
                className={`toggle${on ? ' is-on' : ''}`}
                aria-pressed={on}
                onClick={() => {
                  const switches = [...controls.switches] as ControlState['switches'];
                  switches[i] = !on;
                  patch({ switches });
                }}
              >
                S{i + 1}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`toggle tap${controls.tap ? ' is-on' : ''}`}
            onPointerDown={() => patch({ tap: true })}
            onPointerUp={() => patch({ tap: false })}
            onPointerLeave={() => controls.tap && patch({ tap: false })}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && patch({ tap: true })}
            onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && patch({ tap: false })}
            title="Tap tempo: tap in time with the music to set the speed of echoes and wobbles."
          >
            Tap
          </button>
          <div className="leds" aria-label="Lights">
            {leds.map((on, i) => (
              <span
                key={i}
                className={`led${on ? ' is-on' : ''}`}
                role="img"
                aria-label={`Light ${i + 1} ${on ? 'on' : 'off'}`}
              />
            ))}
          </div>
          <button
            type="button"
            className={`footswitch${controls.enabled ? ' is-on' : ''}`}
            aria-pressed={controls.enabled}
            onClick={() => patch({ enabled: !controls.enabled })}
            title="The footswitch. Off = bypass: you hear your guitar without the effect."
            data-testid="bypass"
          >
            {controls.enabled ? 'Effect on' : 'Bypassed'}
          </button>
        </div>
      </div>
    </div>
  );
}
