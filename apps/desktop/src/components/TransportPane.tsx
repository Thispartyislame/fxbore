import { useEffect, useState } from 'react';
import type { ControlState, Meter, TestSignal } from '@fxstudio/contracts';
import { assemble, getAudioEngine } from '../services.ts';
import { useCompiled } from '../store/index.ts';
import { Knob } from './Knob.tsx';
import { lessonStore } from '../lessons/index.ts';

const SOURCES: Array<{ value: TestSignal; label: string; hint: string }> = [
  {
    value: 'sine',
    label: 'Steady tone (sine)',
    hint: 'A pure beep. Good for hearing volume and tone changes.',
  },
  {
    value: 'sweep',
    label: 'Rising tone (sweep)',
    hint: 'Slides from low to high. Good for hearing filters.',
  },
  { value: 'impulse', label: 'Clicks (impulse)', hint: 'Short clicks. Good for hearing echoes and reverb.' },
  { value: 'noise', label: 'Hiss (noise)', hint: 'Every pitch at once. Good for hearing filters.' },
  { value: 'silence', label: 'Silence', hint: 'Nothing in. Anything you hear is made by the effect.' },
];

export const initialControls = (): ControlState => ({
  pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  switches: [false, false, false, false, false],
  tap: false,
  enabled: true,
});

export function TransportPane() {
  const engine = getAudioEngine();
  const { asm } = useCompiled();
  const [running, setRunning] = useState(engine.running);
  const [source, setSource] = useState<TestSignal>('sine');
  const [controls, setControls] = useState<ControlState>(initialControls);
  const [leds, setLeds] = useState<[boolean, boolean]>([false, false]);
  const [meter, setMeter] = useState<Meter | null>(null);

  useEffect(() => engine.onUserOutputs(setLeds), [engine]);
  useEffect(() => engine.onMeter(setMeter), [engine]);
  useEffect(() => engine.setControls(controls), [engine, controls]);
  // Hot-reload the program while playing, so every change is heard straight away.
  useEffect(() => {
    if (running) void engine.load(assemble(asm));
  }, [engine, asm, running]);

  const play = async () => {
    await engine.load(assemble(asm));
    await engine.setSource({ kind: 'test', signal: source });
    await engine.start();
    setRunning(true);
    lessonStore.getState().markAuditioned();
  };
  const stop = async () => {
    await engine.stop();
    setRunning(false);
  };
  const pickSource = (s: TestSignal) => {
    setSource(s);
    void engine.setSource({ kind: 'test', signal: s });
  };
  const patch = (p: Partial<ControlState>) => setControls((c) => ({ ...c, ...p }));
  const level = meter ? Math.max(0, Math.min(1, (meter.peakDb[0] + 60) / 60)) : 0;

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
          <select value={source} onChange={(e) => pickSource(e.target.value as TestSignal)}>
            {SOURCES.map((s) => (
              <option key={s.value} value={s.value} title={s.hint}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="out-meter" title="How loud the output is. Red means clipping (too loud).">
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
        <p className="pane-hint transport-hint">
          Simulator preview: the sound engine is not connected yet, so nothing plays out loud.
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
