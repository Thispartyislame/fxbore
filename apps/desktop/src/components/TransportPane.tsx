import { useState } from 'react';
import type { GraphNode, PatchGraph } from '@fxstudio/contracts';
import { asmText, blocks, type CompileResult } from '../services.ts';
import { usePlayer } from '../store/player.ts';
import { useControls } from '../store/controls.ts';
import { compileCached, useCompiled, usePatch } from '../store/index.ts';
import { graphForChoice, useAb } from '../store/ab.ts';
import { Knob } from './Knob.tsx';
import { controlUses, drivesUserOutputs } from '../lib/binding.ts';
import { recipeById, useOpenedRecipe } from '../lib/recipes.ts';
import { RecipeControls } from './RecipeControls.tsx';
import { LISTEN_LABELS, useListen } from '../store/listen.ts';
import type { ListenMode } from '../services.ts';
import { whyCantSend } from '../lib/playerPayload.ts';
import { SendToClientDialog } from './SendToClientDialog.tsx';
import type { Recipe } from '../lib/recipes.ts';

export { initialControls } from '../store/controls.ts';

function statusText(running: boolean, compiled: CompileResult, error: string | null): string {
  if (error) return error;
  if (!compiled.sim.ok) return compiled.sim.message;
  return running
    ? 'Playing: your patch is running on a simulated FXCore chip.'
    : 'Press ▶ Play my pedal (at the top of the window) to hear your patch run on a simulated FXCore chip.';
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
  const running = usePlayer((s) => s.running);
  const override = usePlayer((s) => s.override);
  const error = usePlayer((s) => s.error);
  const loadedDigest = usePlayer((s) => s.loadedDigest);
  const engineRate = usePlayer((s) => s.engineRate);
  const trimDb = usePlayer((s) => s.trimDb);
  const controls = useControls((s) => s.controls);
  const leds = useControls((s) => s.leds);
  const graph = usePatch((s) => s.graph);
  const problem = !!error || !compiled.sim.ok;
  const ctl = useControls.getState();
  const ledsUsed = override !== null || drivesUserOutputs(asmText(compiled.asm));
  // An example pedal opened from Home, and nothing loaded since: show what its controls do.
  const opened = useOpenedRecipe();
  const loadSeq = usePatch((s) => s.loadSeq);
  const recipe = opened.id && opened.loadSeq === loadSeq ? recipeById(opened.id) : undefined;

  return (
    <div className="transport">
      <p
        className={`pane-hint transport-hint${problem ? ' is-problem' : ''}`}
        role="status"
        data-testid="sim-status"
        data-sim={error ? 'error' : compiled.sim.ok ? 'ok' : compiled.sim.reason}
        data-loaded={running ? (loadedDigest ?? '') : ''}
        data-rate={engineRate !== null ? String(engineRate) : ''}
        data-trim-db={running ? trimDb.toFixed(1) : '0.0'}
        title={!error && !compiled.sim.ok ? compiled.sim.detail : undefined}
      >
        {statusText(running, compiled, error)}
      </p>
      <div className="transport-tools">
        <ListenPicker />
        <SendToClient recipe={recipe} />
      </div>
      <div className="transport-row">
        <div className="pedal" aria-label="Virtual pedal" data-testid="pedal" data-tour="transport">
          <div className="pedal-knobs">
            {controls.pots.map((v, i) => {
              const uses = controlUses(graph, 'pot', i, titleOf, paramLabel);
              return (
                <Knob
                  key={i}
                  label={`Pot ${i + 1}`}
                  value={v}
                  testId={`knob-${i}`}
                  used={uses.length > 0}
                  title={
                    uses.length
                      ? `Pot ${i + 1} controls ${uses.join(', ')}`
                      : `Pot ${i + 1} isn't used by this patch yet`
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
              role="switch"
              aria-checked={controls.enabled}
              className={`bypass-switch footswitch${controls.enabled ? ' is-on' : ''}`}
              onClick={() => ctl.setEnabled(!controls.enabled)}
              title="Whole pedal: this is the pedal's bypass footswitch. On: you hear your effect. Off (bypass): you hear your guitar without any effect."
              data-testid="bypass"
            >
              {controls.enabled ? 'Whole pedal: On' : 'Whole pedal: Off'}
            </button>
          </div>
          {!ledsUsed && (
            <p className="pedal-note">The lights stay off: nothing in this patch turns them on yet.</p>
          )}
        </div>
        {recipe && (
          <RecipeControls recipe={recipe} className="transport-recipe" testId="sim-recipe-controls" />
        )}
      </div>
    </div>
  );
}

/**
 * "Send to a client…" (ADR-027): save a test player, one web page that plays this patch's program on the
 * simulator. It sends what Export .hex writes: the canvas patch (not an A/B side), as compiled now.
 */
function SendToClient({ recipe }: { recipe: Recipe | undefined }) {
  const [open, setOpen] = useState(false);
  const why = whyCantSend(useCompiled());
  return (
    <div className="send-client-row">
      <button
        type="button"
        className="btn"
        disabled={why !== null}
        onClick={() => setOpen(true)}
        aria-describedby="send-client-why"
        data-testid="send-client"
      >
        Send to a client…
      </button>
      <span id="send-client-why" className="send-client-why" data-testid="send-client-why">
        {why ?? 'A test player file: they open it in their browser, no install.'}
      </span>
      <SendToClientDialog open={open} onClose={() => setOpen(false)} recipe={recipe} />
    </div>
  );
}

/** Headphones: hear the pedal's stereo outputs, or one output in both ears (a listening choice only). */
function ListenPicker() {
  const mode = useListen((s) => s.mode);
  return (
    <label
      className="listen-field"
      title="Only changes what you hear on this computer. The pedal's program and its two outputs stay the same."
    >
      <span>Headphones</span>
      <select
        value={mode}
        onChange={(e) => useListen.getState().setMode(e.target.value as ListenMode)}
        data-testid="listen-mode"
      >
        {(Object.keys(LISTEN_LABELS) as ListenMode[]).map((m) => (
          <option key={m} value={m}>
            {LISTEN_LABELS[m]}
          </option>
        ))}
      </select>
    </label>
  );
}
