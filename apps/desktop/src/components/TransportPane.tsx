import { useEffect, useRef, useState } from 'react';
import type { AudioEngine, GraphNode, PatchGraph } from '@fxstudio/contracts';
import { SOURCE_OPTIONS, sourceFor } from '../lib/sources.ts';
import {
  asmText,
  blocks,
  getAudioEngine,
  simImage,
  type CompileResult,
  type SimEngineHandle,
} from '../services.ts';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { compileCached, usePatch } from '../store/index.ts';
import { graphForChoice, useAb } from '../store/ab.ts';
import { Knob } from './Knob.tsx';
import { lessonStore } from '../lessons/index.ts';
import { controlUses, drivesUserOutputs } from '../lib/binding.ts';

export { initialControls } from '../store/controls.ts';

/** Wait this long after the last edit before reloading the program, so dragging a slider doesn't flood it. */
export const RELOAD_DEBOUNCE_MS = 150;

function statusText(running: boolean, compiled: CompileResult, error: string | null): string {
  if (error) return error;
  if (!compiled.sim.ok) return compiled.sim.message;
  return running
    ? 'Playing: your patch is running on a simulated FXCore chip.'
    : 'Press Play to hear your patch run on a simulated FXCore chip.';
}

const titleOf = (n: GraphNode) => n.label ?? blocks.get(n.type)?.title ?? n.type;
const paramLabel = (n: GraphNode, pid: string) =>
  blocks.get(n.type)?.params.find((p) => p.id === pid)?.label ?? pid;

/** What the simulator plays: the canvas, or (with A/B on) the side you're listening to. */
export function usePlayedGraph(): PatchGraph {
  const graph = usePatch((s) => s.graph);
  const snapshots = usePatch((s) => s.snapshots);
  const ab = useAb();
  if (!ab.on) return graph;
  return graphForChoice(ab.side === 'a' ? ab.a : ab.b, graph, snapshots, ab.other) ?? graph;
}

/** The trim the A/B level match applies to the side being played (0 when off or out of date). */
export function useAbTrim(matchKey: string | null): number {
  const ab = useAb();
  if (!ab.on || !ab.matchLevels || !ab.match || ab.match.key !== matchKey) return 0;
  return ab.match.trimDb[ab.side];
}

export function TransportPane() {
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
  const leds = useControls((s) => s.leds);
  const meter = usePlayer((s) => s.meter);
  const setMeter = (m: typeof meter) => usePlayer.setState({ meter: m });
  const [error, setError] = useState<string | null>(null);
  const [loadedDigest, setLoadedDigest] = useState<string | null>(null);
  const latest = useRef(compiled);
  latest.current = compiled;
  const graph = usePatch((s) => s.graph);
  const matchKey = useAb((s) => s.match?.key ?? null);
  const trimDb = useAbTrim(matchKey);

  useEffect(() => engine?.onUserOutputs((l) => useControls.getState().setLeds(l)), [engine]);
  useEffect(() => engine?.onMeter(setMeter), [engine]);
  useEffect(() => engine?.setControls(controls), [engine, controls]);
  useEffect(() => handle?.setTrimDb(running ? trimDb : 0), [handle, running, trimDb]);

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
    const image = usePlayer.getState().override ?? simImage(r);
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

  const pickSource = (k: string) => usePlayer.getState().setSourceKey(k);
  // A new source (picked here or by a lesson step) is heard straight away while playing.
  useEffect(() => {
    if (engine && running) void setSourceOn(engine, source);
  }, [engine, running, source]);
  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;
  const level = Number.isFinite(peak) ? Math.max(0, Math.min(1, (peak + 60) / 60)) : 0;
  const problem = !!error || !compiled.sim.ok;
  const ctl = useControls.getState();
  const ledsUsed = override !== null || drivesUserOutputs(asmText(compiled.asm));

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
          data-rms-db={
            meter && Number.isFinite(Math.max(...meter.rmsDb)) ? Math.max(...meter.rmsDb).toFixed(1) : '-inf'
          }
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
          data-trim-db={running ? trimDb.toFixed(1) : '0.0'}
          title={!error && !compiled.sim.ok ? compiled.sim.detail : undefined}
        >
          {statusText(running, compiled, error)}
        </p>
      </div>

      <div className="pedal" aria-label="Virtual pedal" data-testid="pedal">
        <div className="pedal-knobs">
          {controls.pots.map((v, i) => {
            const uses = controlUses(graph, 'pot', i, titleOf, paramLabel);
            return (
              <Knob
                key={i}
                label={`Knob ${i + 1}`}
                value={v}
                testId={`knob-${i}`}
                used={uses.length > 0}
                title={
                  uses.length
                    ? `Knob ${i + 1} controls ${uses.join(', ')}`
                    : `Knob ${i + 1} isn't used by this patch yet`
                }
                onChange={(nv) => ctl.setPot(i, nv)}
              />
            );
          })}
        </div>
        <div className="pedal-row">
          <div className="pedal-switches" role="group" aria-label="Switches">
            {controls.switches.map((on, i) => {
              const uses = controlUses(graph, 'switch', i, titleOf, paramLabel);
              return (
                <button
                  key={i}
                  type="button"
                  className={`toggle${on ? ' is-on' : ''}${uses.length ? ' is-used' : ''}`}
                  aria-pressed={on}
                  aria-label={`Switch ${i + 1}`}
                  title={
                    uses.length
                      ? `Switch ${i + 1} controls ${uses.join(', ')}`
                      : `Switch ${i + 1} isn't used by this patch yet`
                  }
                  onClick={() => ctl.setSwitch(i, !on)}
                  data-testid={`switch-${i}`}
                >
                  S{i + 1}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={`toggle tap${controls.tap ? ' is-on' : ''}`}
            onPointerDown={() => ctl.setTap(true)}
            onPointerUp={() => ctl.setTap(false)}
            onPointerLeave={() => ctl.setTap(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && ctl.setTap(true)}
            onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && ctl.setTap(false)}
            title="Tap tempo: tap in time with the music to set the speed of echoes and wobbles."
            data-testid="tap"
          >
            Tap
          </button>
          <div
            className={`leds${ledsUsed ? '' : ' is-unused'}`}
            aria-label="Lights"
            data-testid="leds"
            data-used={ledsUsed ? 'yes' : 'no'}
            title={
              ledsUsed
                ? 'The two lights on the pedal, lit by your patch.'
                : 'Nothing in this patch lights the lights yet, so they stay off.'
            }
          >
            {leds.map((on, i) => (
              <span
                key={i}
                className={`led${on ? ' is-on' : ''}`}
                role="img"
                aria-label={`Light ${i + 1} ${on ? 'on' : 'off'}`}
                data-testid={`led-${i}`}
              />
            ))}
          </div>
          <button
            type="button"
            className={`footswitch${controls.enabled ? ' is-on' : ''}`}
            aria-pressed={controls.enabled}
            onClick={() => ctl.setEnabled(!controls.enabled)}
            title="The footswitch. Off = bypass: you hear your guitar without the effect."
            data-testid="bypass"
          >
            {controls.enabled ? 'Effect on' : 'Bypassed'}
          </button>
        </div>
        {!ledsUsed && (
          <p className="pedal-note">The lights stay off: nothing in this patch turns them on yet.</p>
        )}
      </div>
    </div>
  );
}
