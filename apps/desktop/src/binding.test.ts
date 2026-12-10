/**
 * Universal bindings, snapshots and A/B level matching, checked on the real pipeline: the store makes the
 * binding exactly as the inspector does, then lower -> compile -> assemble -> A1's emulator plays it.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, ParamDef, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { runProgram } from '@fxstudio/fxcore-core';
import { compilePatch, simImage } from './services.ts';
import { createPatchStore } from './store/patchStore.ts';
import { graphWithSnapshot } from './store/ab.ts';
import {
  controlUses,
  defaultRange,
  drivesUserOutputs,
  firstFreeIndex,
  makeBinding,
  pressSwitchIndexes,
  pressSwitchTitle,
  sourcesFor,
  switchReaders,
  sugarSourceText,
  TAP_FASTEST_HZ,
} from './lib/binding.ts';
import { matchTrims, measureLoudness, sourceSamples } from './lib/loudness.ts';
import { sliderValue, SNAP_TO_DEFAULT, toSlider } from './lib/format.ts';

const RATE = 48000;
const store = () => createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });
const gainDef = BLOCKS.get('util.gain')!;
const amount = gainDef.params.find((p) => p.id === 'amount')!;

function chain(blockType = 'util.gain') {
  const s = store();
  const st = s.getState;
  const i = st().addNode('io.input', { x: 0, y: 0 });
  const g = st().addNode(blockType, { x: 200, y: 0 });
  const o = st().addNode('io.output', { x: 400, y: 0 });
  st().connect({ node: i, port: 'l' }, { node: g, port: 'in' });
  st().connect({ node: g, port: 'out' }, { node: o, port: 'l' });
  st().connect({ node: g, port: 'out' }, { node: o, port: 'r' });
  return { s, g };
}

const knobs = (i: number, v: number): ControlState => {
  const pots: ControlState['pots'] = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
  pots[i] = v;
  return { pots, switches: [false, false, false, false, false], tap: false, enabled: true };
};

/** Steady RMS of a -12 dBFS 440 Hz sine through the patch, with `controls`. */
function levelDb(g: PatchGraph, controls: ControlState): number {
  const r = compilePatch(g);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  expect(r.sim.ok).toBe(true);
  return measureLoudness(simImage(r), sourceSamples('test:sine', RATE, 1), controls, RATE).rmsDb;
}

describe('sugar binding labels are 1-based', () => {
  it('index 0 is "Pot 1", switch index 4 is "Switch 5"', () => {
    const base = { min: 0, max: 1, curve: 'linear' as const, smoothingMs: 0, invert: false };
    expect(sugarSourceText({ kind: 'pot', index: 0, ...base })).toBe('Pot 1');
    expect(sugarSourceText({ kind: 'pot', index: 5, ...base })).toBe('Pot 6');
    expect(sugarSourceText({ kind: 'switch', index: 4, off: 0, on: 1 })).toBe('Switch 5');
    expect(sugarSourceText({ kind: 'tap', ...base })).toBe('Tap tempo');
    expect(sugarSourceText({ kind: 'lfo', shape: 'sine', rateHz: 2, ...base })).toBe('LFO 2 Hz');
  });
});

describe('making bindings', () => {
  it('a bound Gain covers its whole range, boost included (-60..+12 dB)', () => {
    expect(defaultRange('util.gain', amount)).toEqual({ min: -60, max: 12 });
  });

  it('keeps range/curve/invert when switching between knob, LFO and tap', () => {
    const pot = makeBinding('pot', amount, undefined, 0, { pot: 1, switch: 0 }) as Extract<
      ParamBinding,
      { kind: 'pot' }
    >;
    expect(pot).toMatchObject({ kind: 'pot', index: 1, min: -60, max: 0, curve: 'log', invert: false });
    expect(pot.smoothingMs).toBeGreaterThan(0);
    const lfo = makeBinding('lfo', amount, { ...pot, min: -30, invert: true }, 0, { pot: 0, switch: 0 });
    expect(lfo).toMatchObject({ kind: 'lfo', shape: 'sine', min: -30, max: 0, invert: true });
    expect(makeBinding('const', amount, lfo, -6, { pot: 0, switch: 0 })).toEqual({
      kind: 'const',
      value: -6,
    });
  });

  it('a Pot or Switch block counts as using its number, so a new binding skips it', () => {
    const s = store();
    const st = s.getState;
    st().addNode('control.pot', { x: 0, y: 0 }); // Pot 1 by default
    const sw = st().addNode('control.switch', { x: 0, y: 100 });
    st().setParam(sw, 'index', 2); // Switch 2
    expect(firstFreeIndex(st().graph, 'pot')).toBe(1);
    expect(firstFreeIndex(st().graph, 'switch')).toBe(0);
    st().addNode('control.switch', { x: 0, y: 200 }); // Switch 1
    expect(firstFreeIndex(st().graph, 'switch')).toBe(2);
  });

  it('a new knob binding takes the first knob nothing else uses', () => {
    const { s, g } = chain();
    expect(firstFreeIndex(s.getState().graph, 'pot')).toBe(0);
    s.getState().setBinding(g, 'amount', makeBinding('pot', amount, undefined, 0, { pot: 0, switch: 0 }));
    expect(firstFreeIndex(s.getState().graph, 'pot')).toBe(1);
    // ...but the setting being re-bound doesn't count against itself.
    expect(firstFreeIndex(s.getState().graph, 'pot', { node: g, param: 'amount' })).toBe(0);
    expect(
      controlUses(
        s.getState().graph,
        'pot',
        0,
        () => 'Gain',
        () => 'Amount',
      ),
    ).toEqual(['Gain: Amount']);
  });
});

describe('a bound setting follows its source in the emulator', () => {
  it('Gain bound to Knob 2 (-40..0 dB, linear): knob up vs down is 40 dB apart; Knob 1 does nothing', () => {
    const { s, g } = chain();
    s.getState().setBinding(g, 'amount', {
      kind: 'pot',
      index: 1,
      min: -40,
      max: 0,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const graph = s.getState().graph;
    const up = levelDb(graph, knobs(1, 1));
    const down = levelDb(graph, knobs(1, 0));
    const sineRms = -12 - 3.01; // a -12 dBFS sine
    expect(up).toBeCloseTo(sineRms, 0);
    expect(up - down).toBeGreaterThan(39);
    expect(up - down).toBeLessThan(41);
    // Knob 1 is not bound: moving it changes nothing.
    const k1 = knobs(1, 1);
    k1.pots[0] = 0;
    expect(levelDb(graph, k1)).toBeCloseTo(up, 3);
  });

  it('invert swaps the ends', () => {
    const { s, g } = chain();
    s.getState().setBinding(g, 'amount', {
      kind: 'pot',
      index: 1,
      min: -40,
      max: 0,
      curve: 'linear',
      smoothingMs: 0,
      invert: true,
    });
    const graph = s.getState().graph;
    expect(levelDb(graph, knobs(1, 0)) - levelDb(graph, knobs(1, 1))).toBeGreaterThan(39);
  });

  it('Gain bound to Switch 3 (off -30 dB, on 0 dB) jumps by 30 dB', () => {
    const { s, g } = chain();
    s.getState().setBinding(g, 'amount', { kind: 'switch', index: 2, off: -30, on: 0 });
    const graph = s.getState().graph;
    const off = knobs(0, 0.5);
    const on = knobs(0, 0.5);
    on.switches[2] = true;
    const d = levelDb(graph, on) - levelDb(graph, off);
    expect(d).toBeGreaterThan(29);
    expect(d).toBeLessThan(31);
  });

  it('Gain bound to an LFO wobbles the level (not steady), between the range ends', () => {
    const { s, g } = chain();
    s.getState().setBinding(g, 'amount', {
      kind: 'lfo',
      shape: 'sine',
      rateHz: 4,
      min: -40,
      max: 0,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
    const r = compilePatch(s.getState().graph);
    expect(r.sim.ok).toBe(true);
    const input = sourceSamples('test:sine', RATE, 1);
    // Peak over 10 ms windows of one render, after the first quarter second.
    const out = runOut(simImage(r), input);
    const win = RATE / 100;
    const peaks: number[] = [];
    for (let i = RATE / 4; i + win <= out.length; i += win) {
      let p = 0;
      for (let j = i; j < i + win; j++) p = Math.max(p, Math.abs(out[j]!));
      peaks.push(20 * Math.log10(p));
    }
    expect(Math.max(...peaks) - Math.min(...peaks)).toBeGreaterThan(20);
    expect(Math.max(...peaks)).toBeLessThan(-11);
  });
});

function runOut(image: ReturnType<typeof simImage>, input: Float32Array): Float32Array {
  return runProgram(image, [input, input], knobs(0, 0), input.length)[0];
}

describe('snapshots', () => {
  it('save, change, recall (one undo step), and undo brings the change back', () => {
    const { s, g } = chain();
    const st = s.getState;
    st().setParam(g, 'amount', -6);
    const id = st().saveSnapshot();
    expect(st().snapshots.map((x) => x.name)).toEqual(['Snapshot 1']);
    st().setParam(g, 'amount', -20);
    const before = st().past.length;
    st().recallSnapshot(id);
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount).toEqual({ kind: 'const', value: -6 });
    expect(st().past.length).toBe(before + 1);
    expect(st().past.at(-1)!.label).toBe('Recall Snapshot 1');
    st().undo();
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount).toEqual({ kind: 'const', value: -20 });
  });

  it('a snapshot keeps knob bindings but never touches wires', () => {
    const { s, g } = chain();
    const st = s.getState;
    st().setBinding(g, 'amount', makeBinding('pot', amount, undefined, 0, { pot: 2, switch: 0 }));
    const id = st().saveSnapshot('Knob 3 volume');
    st().setParam(g, 'amount', -3);
    st().recallSnapshot(id);
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount).toMatchObject({ kind: 'pot', index: 2 });
    // Now wire a Pot block into Amount: the wire replaces the knob binding, and recalling a snapshot must
    // leave the wire alone (wires are the patch's wiring, not a setting).
    const pot = st().addNode('control.pot', { x: 0, y: 200 });
    expect(st().connect({ node: pot, port: 'out' }, { node: g, port: 'amount' })).toBeNull();
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount!.kind).toBe('wire');
    st().recallSnapshot(id);
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount!.kind).toBe('wire');
  });

  it('A/B with a snapshot plays the snapshot settings without changing the canvas', () => {
    const { s, g } = chain();
    const st = s.getState;
    st().setParam(g, 'amount', -20);
    const id = st().saveSnapshot();
    st().setParam(g, 'amount', 0);
    const snap = st().snapshots.find((x) => x.id === id)!;
    const b = graphWithSnapshot(st().graph, snap);
    expect(graphWithSnapshot(st().graph, snap)).toBe(b); // cached: compiles once
    expect(st().graph.nodes.find((n) => n.id === g)!.params.amount).toEqual({ kind: 'const', value: 0 });
    const la = levelDb(st().graph, knobs(0, 0));
    const lb = levelDb(b, knobs(0, 0));
    expect(la - lb).toBeCloseTo(20, 0);
    // Level match turns the louder side (A) down by the measured difference.
    const t = matchTrims(la, lb);
    expect(t.b).toBe(0);
    expect(t.a).toBeCloseTo(-(la - lb), 1);
  });
});

describe('level matching', () => {
  it('trims only the louder side, never boosts, and ignores silence', () => {
    expect(matchTrims(-10, -16)).toEqual({ a: -6, b: 0 });
    expect(matchTrims(-16, -10)).toEqual({ a: 0, b: -6 });
    expect(matchTrims(-10, -10)).toEqual({ a: 0, b: 0 });
    expect(matchTrims(-10, -Infinity)).toEqual({ a: 0, b: 0 });
  });

  it('measures the built-in guitar riff through a real drive patch and reports clipping', () => {
    const { s, g } = chain('dyn.drive');
    const r = compilePatch(s.getState().graph);
    expect(r.sim.ok).toBe(true);
    const m = measureLoudness(simImage(r), sourceSamples('clip:guitar-riff', RATE, 2), knobs(0, 0), RATE);
    expect(Number.isFinite(m.rmsDb)).toBe(true);
    expect(m.peakDb).toBeLessThanOrEqual(0);
    void g;
  });
});

describe('sliders stick to the default and the LEDs know when nothing lights them', () => {
  it('a drag within the snap zone lands exactly on 0 dB', () => {
    const p: ParamDef = amount;
    const d = toSlider(p, 0);
    expect(sliderValue(p, d + SNAP_TO_DEFAULT * 0.9)).toBe(0);
    expect(sliderValue(p, d - SNAP_TO_DEFAULT * 0.9)).toBe(0);
    expect(sliderValue(p, d + SNAP_TO_DEFAULT * 2)).not.toBe(0);
    // The snap zone on Gain is wider than the old ~5 px target (±0.5 dB over a 72 dB, 200 px slider).
    expect(SNAP_TO_DEFAULT * 72).toBeGreaterThan(1);
  });

  it('LEDs: only SET USERn drives them', () => {
    expect(drivesUserOutputs('cpy_cs r0, in0\n')).toBe(false);
    expect(drivesUserOutputs('  set user1|4, r0\n')).toBe(true);
    const r = compilePatch(chain().s.getState().graph);
    expect(drivesUserOutputs(r.asm.lines.map((l) => l.text).join('\n'))).toBe(false);
  });
});

describe('tap tempo is offered where it follows the taps (ADR-023)', () => {
  const param = (type: string, id: string): ParamDef => {
    const p = BLOCKS.get(type)?.params.find((q) => q.id === id);
    if (!p) throw new Error(`${type}.${id} missing`);
    return p;
  };

  it('offers tap on every speed and on no frequency it could never reach', () => {
    expect(TAP_FASTEST_HZ).toBe(20);
    for (const d of BLOCKS.values())
      for (const p of d.params) {
        if (p.unit !== 'Hz' || !p.bindable) continue;
        const reachable = (p.max ?? Infinity) <= TAP_FASTEST_HZ;
        expect(sourcesFor(p).includes('tap'), `${d.type}.${p.id}`).toBe(reachable);
      }
    expect(sourcesFor(param('mod.tremolo', 'rate'))).toContain('tap');
    expect(sourcesFor(param('filter.svf', 'freq'))).not.toContain('tap');
  });

  it('a time on tap starts at the setting minimum', () => {
    const p = param('time.delay', 'time');
    const b = makeBinding('tap', p, undefined, 300, { pot: 0, switch: 0 }, 'time.delay');
    expect(b.kind === 'tap' && b.min).toBe(p.min ?? 0);
  });
});

describe('press switches (ADR-029): a toggle-mode Switch block flips on each press', () => {
  /** Input -> Mixer (wet from the input, dry unwired) -> Output L/R, Mix wired from a Switch block. */
  function toggled(mode: 'toggle' | 'momentary', number = 1) {
    const s = store();
    const st = s.getState;
    const i = st().addNode('io.input', { x: 0, y: 0 });
    const m = st().addNode('util.mixer', { x: 200, y: 0 });
    const o = st().addNode('io.output', { x: 400, y: 0 });
    const sw = st().addNode('control.switch', { x: 0, y: 200 });
    st().setParam(sw, 'mode', mode);
    st().setParam(sw, 'index', number);
    st().connect({ node: i, port: 'l' }, { node: m, port: 'wet' });
    st().connect({ node: m, port: 'out' }, { node: o, port: 'l' });
    st().connect({ node: sw, port: 'out' }, { node: m, port: 'mix' });
    return { s, sw, m };
  }

  it('lists the switches toggle blocks read, 0-based, once each; momentary blocks and bindings latch', () => {
    const { s } = toggled('toggle', 3);
    const st = s.getState;
    expect(pressSwitchIndexes(st().graph)).toEqual([2]);
    const again = st().addNode('control.switch', { x: 0, y: 300 });
    st().setParam(again, 'mode', 'toggle');
    st().setParam(again, 'index', 3);
    const five = st().addNode('control.switch', { x: 0, y: 400 });
    st().setParam(five, 'mode', 'toggle');
    st().setParam(five, 'index', 5);
    st().addNode('control.switch', { x: 0, y: 500 }); // momentary, Switch 1
    expect(pressSwitchIndexes(st().graph)).toEqual([2, 4]);
    expect(pressSwitchIndexes(toggled('momentary').s.getState().graph)).toEqual([]);
    // A switch binding reads the level: not a press button.
    const { s: b, g } = chain();
    b.getState().setBinding(g, 'amount', { kind: 'switch', index: 0, off: -30, on: 0 });
    expect(pressSwitchIndexes(b.getState().graph)).toEqual([]);
  });

  it('says in plain words what a press does, and who only hears it while held', () => {
    const { s } = toggled('toggle', 1);
    const st = s.getState;
    const gain = st().addNode('util.gain', { x: 0, y: 600 });
    st().setBinding(gain, 'amount', { kind: 'switch', index: 0, off: -30, on: 0 });
    const r = switchReaders(
      st().graph,
      0,
      (n) => (n.type === 'util.gain' ? 'Gain' : 'Switch'),
      () => 'Amount',
    );
    expect(r).toEqual({ toggle: ['Switch block'], level: ['Gain: Amount'] });
    expect(pressSwitchTitle(0, { toggle: ['Mixer: Mix'], level: [] })).toBe(
      'Switch 1 is a press button: each press turns Mixer: Mix on or off, like stepping on a footswitch.',
    );
    expect(pressSwitchTitle(0, r)).toMatch(/Gain: Amount also reads Switch 1, but only hears it as on while/);
  });

  it('on the emulator: press, release, press, release turns the sound on, keeps it, then off', () => {
    const { s } = toggled('toggle');
    const r = compilePatch(s.getState().graph);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const img = simImage(r);
    const n = RATE / 10;
    const sine = new Float32Array(8 * n).map((_, k) => 0.25 * Math.sin((2 * Math.PI * 440 * k) / RATE));
    const at = (k: number, down: boolean) => ({
      at: k * n,
      controls: {
        pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
        switches: [down, false, false, false, false],
        tap: false,
        enabled: true,
      } as ControlState,
    });
    // Up, press, release, (held up), press, release, ...: each press flips, each release changes nothing.
    const out = runProgram(
      img,
      [sine, sine],
      [at(0, false), at(1, true), at(2, false), at(4, true), at(5, false)],
    )[0];
    const peak = (k: number) => {
      let p = 0;
      for (let f = k * n + n / 2; f < (k + 1) * n; f++) p = Math.max(p, Math.abs(out[f]!));
      return p;
    };
    expect(peak(0)).toBeLessThan(1e-4); // off at start
    expect(peak(1)).toBeGreaterThan(0.2); // pressed: on
    expect(peak(3)).toBeGreaterThan(0.2); // released: still on
    expect(peak(4)).toBeLessThan(1e-4); // pressed again: off
    expect(peak(6)).toBeLessThan(1e-4); // released: still off
  });
});
