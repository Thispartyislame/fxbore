import { describe, expect, it } from 'vitest';
import type { GraphNode, ProgramImage } from '@fxstudio/contracts';
import { createEmulator } from '@fxstudio/fxcore-core';
import { blocks, compilePatch } from '../services.ts';
import { buildDemoPatch, DEMO_IDS, demoParams, type DemoPatch } from './hearIt.ts';

function graphOf(d: DemoPatch) {
  if (!d.ok) throw new Error(d.reason);
  return d.graph;
}
import { initialControls } from '../store/controls.ts';

const def = (t: string) => blocks.get(t)!;

/** Run an image on the real emulator with a -12 dBFS 440 Hz sine; returns the left output. */
function run(image: ProgramImage, seconds = 1, rate = 48000): Float32Array {
  return runStereo(image, seconds, rate)[0];
}

/**
 * Run an image on the real emulator with a -12 dBFS 440 Hz sine (only the first `burstS` seconds, if given)
 * into both inputs; returns [left, right] outputs.
 */
function runStereo(
  image: ProgramImage,
  seconds = 1,
  rate = 48000,
  burstS = Infinity,
): [Float32Array, Float32Array] {
  const emu = createEmulator(rate);
  emu.load(image);
  emu.setControls(initialControls());
  const n = Math.round(seconds * rate);
  const amp = 10 ** (-12 / 20);
  const inL = new Float32Array(n);
  for (let i = 0; i < n && i < burstS * rate; i++) inL[i] = amp * Math.sin((2 * Math.PI * 440 * i) / rate);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let i = 0; i < n; i += 128) {
    const f = Math.min(128, n - i);
    emu.process(
      inL.subarray(i, i + f),
      inL.subarray(i, i + f),
      outL.subarray(i, i + f),
      outR.subarray(i, i + f),
      f,
    );
  }
  return [outL, outR];
}

const rmsDb = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return 10 * Math.log10(s / (to - from));
};

describe('Hear it demo patches', () => {
  it('every sound or control block gets a demo that compiles and runs on the simulator', () => {
    const playable: string[] = [];
    const not: string[] = [];
    for (const [type, d] of blocks) {
      const demo = buildDemoPatch(d, demoParams(d, 'demo'));
      if (!demo.ok) {
        not.push(type);
        continue;
      }
      const r = compilePatch(demo.graph);
      expect(
        r.diagnostics.filter((x) => x.severity === 'error'),
        type,
      ).toEqual([]);
      expect(r.sim.ok, type).toBe(true);
      playable.push(type);
    }
    // Input/Output have nothing to compare; a Switch only gives an on/off (logic) signal; an LED lights a light.
    expect(not.sort()).toEqual(['control.switch', 'io.input', 'io.output', 'output.led']);
    expect(playable.length).toBe(blocks.size - 4);
    const led = buildDemoPatch(def('output.led'), demoParams(def('output.led'), 'demo'));
    expect(led.ok ? '' : led.reason).toMatch(/pedal's lights/);
  });

  it('is deterministic: the same block and settings give the same program', () => {
    const a = compilePatch(graphOf(buildDemoPatch(def('time.delay'), demoParams(def('time.delay'), 'demo'))));
    const b = compilePatch(graphOf(buildDemoPatch(def('time.delay'), demoParams(def('time.delay'), 'demo'))));
    expect(a.image!.digest).toBe(b.image!.digest);
  });

  it("'demo' uses the author's suggested settings, 'mine' the block's own constant settings", () => {
    const g = def('util.gain');
    expect(demoParams(g, 'demo')).toEqual({ amount: -12 });
    const node: GraphNode = {
      id: 'gain-1',
      type: 'util.gain',
      typeVersion: g.version,
      position: { x: 0, y: 0 },
      params: { amount: { kind: 'const', value: -6 } },
    };
    expect(demoParams(g, 'mine', node)).toEqual({ amount: -6 });
    // A wired setting isn't a number the demo can use: it falls back to the default.
    const wired = {
      ...node,
      params: { amount: { kind: 'wire', from: { node: 'p', port: 'out' } } },
    } as unknown as GraphNode;
    expect(demoParams(g, 'mine', wired)).toEqual({ amount: 0 });
  });

  it('Gain at -6 dB really plays 6 dB quieter on the emulator', () => {
    const demo = buildDemoPatch(def('util.gain'), { amount: -6 });
    expect(demo.ok).toBe(true);
    const out = run(compilePatch(graphOf(demo)).image!);
    const level = rmsDb(out, 4800);
    // Input sine RMS is -12 dBFS - 3.01 dB; Gain -6 dB brings it to about -21 dB.
    expect(level).toBeCloseTo(-12 - 3.0103 - 6, 1);
  });

  it("Tremolo's level goes up and down over time; Input -> Output alone does not", () => {
    const t = def('mod.tremolo');
    const out = run(compilePatch(graphOf(buildDemoPatch(t, demoParams(t, 'demo')))).image!, 1);
    const win = 480; // 10 ms windows
    const levels: number[] = [];
    for (let i = 4800; i + win <= out.length; i += win) levels.push(rmsDb(out, i, i + win));
    const swing = Math.max(...levels) - Math.min(...levels);
    // Depth 70%: the level should swing by several dB (ideal: 20*log10(1/0.3) = 10.5 dB).
    console.log(`tremolo swing ${swing.toFixed(2)} dB`);
    expect(swing).toBeGreaterThan(6);
  });

  it('mono blocks feed both speakers; ping-pong and pan feed left and right from their own outputs', () => {
    const stereo: string[] = [];
    for (const [type, d] of blocks) {
      const demo = buildDemoPatch(d, demoParams(d, 'demo'));
      if (!demo.ok) continue;
      const toOut = (side: 'l' | 'r') =>
        demo.graph.edges
          .filter((e) => e.to.node === DEMO_IDS.output && e.to.port === side)
          .map((e) => `${e.from.node}.${e.from.port}`);
      if (demo.stereo) {
        stereo.push(type);
        expect(toOut('l'), type).toEqual([`${DEMO_IDS.block}.l`]);
        expect(toOut('r'), type).toEqual([`${DEMO_IDS.block}.r`]);
      } else {
        expect(toOut('l'), type).toHaveLength(1);
        expect(toOut('r'), type).toEqual(toOut('l'));
      }
    }
    expect(stereo.sort()).toEqual(['time.pingpong', 'util.pan']);
  });

  it('Pan at -70% really plays louder on the left than the right on the emulator', () => {
    const pan = def('util.pan');
    const [l, r] = runStereo(compilePatch(graphOf(buildDemoPatch(pan, demoParams(pan, 'demo')))).image!);
    const diff = rmsDb(l, 4800) - rmsDb(r, 4800);
    console.log(`pan -70%: left ${rmsDb(l, 4800).toFixed(2)} dB, right ${rmsDb(r, 4800).toFixed(2)} dB`);
    expect(diff).toBeGreaterThan(6);
  });

  it('Ping-pong echoes really alternate between the speakers on the emulator', () => {
    const pp = def('time.pingpong');
    const rate = 48000;
    // A 20 ms burst; the demo's echo time is 180 ms. Look at each echo after the burst has ended.
    const [l, r] = runStereo(
      compilePatch(graphOf(buildDemoPatch(pp, demoParams(pp, 'demo')))).image!,
      1,
      rate,
      0.02,
    );
    const at = (x: Float32Array, ms: number) =>
      rmsDb(x, Math.round(((ms - 10) / 1000) * rate), Math.round(((ms + 40) / 1000) * rate));
    const first = at(l, 180) - at(r, 180);
    const second = at(l, 360) - at(r, 360);
    console.log(`ping-pong echo 1 L-R ${first.toFixed(1)} dB, echo 2 L-R ${second.toFixed(1)} dB`);
    // Each echo is clearly louder on one side, and the two echoes are on opposite sides.
    expect(Math.abs(first)).toBeGreaterThan(10);
    expect(Math.abs(second)).toBeGreaterThan(10);
    expect(Math.sign(first)).toBe(-Math.sign(second));
  });

  it('a knob (Pot) is heard through a Gain whose Amount it controls', () => {
    const demo = buildDemoPatch(def('control.pot'), demoParams(def('control.pot'), 'demo'));
    expect(demo.ok && demo.via).toBe('gain');
    const g = graphOf(demo);
    const carrier = g.nodes.find((n) => n.id === DEMO_IDS.carrier)!;
    expect(carrier.params.amount).toMatchObject({ kind: 'wire', from: { node: DEMO_IDS.block } });
  });
});
