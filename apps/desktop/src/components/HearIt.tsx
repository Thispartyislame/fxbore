import { useEffect, useMemo, useRef, useState } from 'react';
import type { BlockDef, GraphNode, Meter } from '@fxstudio/contracts';
import { getAudioEngine, type SimEngineHandle } from '../services.ts';
import { compileCached, usePatch } from '../store/index.ts';
import { usePlayer } from '../store/player.ts';
import {
  buildDemoPatch,
  demoParams,
  demoSourceKey,
  FALLBACK_SOURCE,
  type DemoSettings,
} from '../lib/hearIt.ts';
import { SOURCE_OPTIONS, sourceFor } from '../lib/sources.ts';
import { initialControls } from '../store/controls.ts';

type Side = 'before' | 'after';

const dbText = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v.toFixed(2) : '-inf');

/**
 * "Preview this block": the one-click before/after demo of a block (brief §4.6). Plays a sound through
 * Input -> [block] -> Output on the real emulator. It is deliberately the *secondary* play control: the main
 * one is "Play my pedal" in the top bar, which plays the whole patch. The "This block: On/Off" switch picks
 * after (the chip's output) or before (the sound going in, bypassing the chip). It never starts playback, so
 * it can't be mistaken for another play button.
 */
export function HearIt({ def, node }: { def: BlockDef; node: GraphNode }) {
  const sampleRate = usePatch((s) => s.graph.globals.sampleRate);
  const [settings, setSettings] = useState<DemoSettings>('demo');
  const [playing, setPlaying] = useState(false);
  const [side, setSide] = useState<Side>('after');
  const [sourceNote, setSourceNote] = useState<string | null>(null);
  const [srcKey, setSrcKey] = useState(() => demoSourceKey(def));
  useEffect(() => setSrcKey(demoSourceKey(def)), [def]);
  const [error, setError] = useState<string | null>(null);
  const [meter, setMeter] = useState<Meter | null>(null);
  const handle = useRef<SimEngineHandle | null>(null);
  const owner = usePlayer((s) => s.owner);

  // Only the settings that matter for the demo, so unrelated canvas edits don't rebuild it.
  const mine = settings === 'mine' ? JSON.stringify(demoParams(def, 'mine', node)) : '';
  const demo = useMemo(
    () => buildDemoPatch(def, mine ? JSON.parse(mine) : demoParams(def, 'demo'), sampleRate),
    [def, mine, sampleRate],
  );
  const compiled = useMemo(() => (demo.ok ? compileCached(demo.graph) : null), [demo]);
  const image = compiled?.sim.ok ? compiled.image : null;

  const stop = async () => {
    setPlaying(false);
    setMeter(null);
    usePlayer.getState().release('hearit');
    await handle.current?.engine.stop();
  };

  // Someone else ("Play my pedal") took the engine: we are no longer playing.
  useEffect(() => {
    if (playing && owner !== 'hearit') {
      setPlaying(false);
      setMeter(null);
    }
  }, [owner, playing]);

  // Selecting another block (or closing the inspector) stops the demo.
  useEffect(
    () => () => {
      if (usePlayer.getState().owner === 'hearit') {
        usePlayer.getState().release('hearit');
        void handle.current?.engine.stop();
      }
    },
    [def.type, node.id],
  );

  useEffect(() => {
    if (!playing || !handle.current) return;
    return handle.current.engine.onMeter(setMeter);
  }, [playing]);

  // Changing "your settings" while playing reloads the program so you hear the change.
  const loadedDigest = useRef<string | null>(null);
  useEffect(() => {
    const h = handle.current;
    if (!playing || !h || !image || image.digest === loadedDigest.current) return;
    loadedDigest.current = image.digest;
    void h.engine.load(image);
  }, [playing, image]);

  /** Play `key` into the demo; if that sound can't be played, a steady tone instead (and say so). */
  const applySource = async (e: SimEngineHandle['engine'], key: string) => {
    try {
      await e.setSource(sourceFor(key));
      setSourceNote(null);
    } catch {
      await e.setSource(FALLBACK_SOURCE);
      setSourceNote("That sound couldn't be played here, so you hear a steady tone instead.");
    }
  };

  const play = async (startSide: Side = side) => {
    if (!image) return;
    try {
      setError(null);
      usePlayer.getState().claim('hearit');
      const h = await getAudioEngine(sampleRate);
      handle.current = h;
      h.setTrimDb(0); // a demo is never level-matched
      const e = h.engine;
      await e.stop();
      e.setControls(initialControls());
      await e.load(image);
      loadedDigest.current = image.digest;
      await applySource(e, srcKey);
      e.setMonitor(startSide === 'before' ? 'dry' : 'wet');
      setSide(startSide);
      await e.start();
      setPlaying(true);
    } catch (err) {
      usePlayer.getState().release('hearit');
      setError(
        `Couldn't play the demo on this computer. (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };

  const pickSource = (k: string) => {
    setSrcKey(k);
    if (playing && handle.current) void applySource(handle.current.engine, k);
  };

  const pick = (s: Side) => {
    setSide(s);
    if (playing) handle.current?.engine.setMonitor(s === 'before' ? 'dry' : 'wet');
  };

  const peak = meter ? Math.max(meter.peakDb[0], meter.peakDb[1]) : -Infinity;

  if (!demo.ok) {
    return (
      <div className="hear-it" data-testid="hear-it" data-state="unavailable">
        <p className="hear-it-none">{demo.reason}</p>
      </div>
    );
  }
  const reason = compiled && !compiled.sim.ok ? compiled.sim.message : null;

  return (
    <div
      className="hear-it"
      data-testid="hear-it"
      data-state={playing ? side : 'stopped'}
      data-peak-db={Number.isFinite(peak) ? peak.toFixed(2) : '-inf'}
      data-peak-l-db={dbText(meter?.peakDb[0])}
      data-peak-r-db={dbText(meter?.peakDb[1])}
      data-stereo={demo.stereo ? 'yes' : 'no'}
    >
      <div className="hear-it-row">
        <button
          type="button"
          className="btn btn-small hear-it-play"
          onClick={() => (playing ? void stop() : void play())}
          disabled={!image}
          data-testid="hear-it-play"
          title={
            image
              ? 'Play just this block on a test sound'
              : `Can't preview this block right now${reason ? `: ${reason}` : '.'}`
          }
        >
          {playing ? '■ Stop preview' : '▶ Preview this block'}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={side === 'after'}
          className={`bypass-switch${side === 'after' ? ' is-on' : ''}`}
          onClick={() => pick(side === 'after' ? 'before' : 'after')}
          disabled={!image}
          data-testid="hear-it-bypass"
          title={
            side === 'after'
              ? 'On: the preview plays the sound after this block, as the chip makes it. Click to hear it without this block.'
              : 'Off: the preview plays the sound going in, without this block. Click to hear it with this block.'
          }
        >
          This block: {side === 'after' ? 'On' : 'Off'}
        </button>
      </div>
      <p className="hear-it-what">
        Plays just this block on a test sound, so you can learn what it does. To hear your whole pedal, use
        Play my pedal.
      </p>
      <label className="hear-it-settings">
        <span>Sound</span>
        <select value={srcKey} onChange={(e) => pickSource(e.target.value)} data-testid="hear-it-source">
          {SOURCE_OPTIONS.filter((o) => o.key !== 'test:silence').map((o) => (
            <option key={o.key} value={o.key} title={o.hint}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label className="hear-it-settings">
        <input
          type="checkbox"
          checked={settings === 'mine'}
          onChange={(e) => setSettings(e.target.checked ? 'mine' : 'demo')}
          data-testid="hear-it-mine"
        />
        Use this block&apos;s settings (instead of the demo settings)
      </label>
      {demo.stereo && (
        <p className="hear-it-note" data-testid="hear-it-stereo">
          This block sends different sound to the left and right speakers. Use headphones or two speakers to
          hear it move.
        </p>
      )}
      {demo.via === 'gain' && (
        <p className="hear-it-note">
          This block doesn&apos;t make sound itself, so the demo uses it to move the volume of a Gain block.
        </p>
      )}
      {playing && sourceNote && <p className="hear-it-note">{sourceNote}</p>}
      {(error ?? reason) && <p className="hear-it-note is-problem">{error ?? reason}</p>}
    </div>
  );
}
