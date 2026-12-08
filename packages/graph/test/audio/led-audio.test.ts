/**
 * Emulated assertions for output.led (brief §5 gate 5): the real lower -> compile -> assemble, then the emulator
 * (`createEmulator`, package root), reading the two user outputs (`Emulator.userOutputs()`, the same call the
 * audio host uses to light the Simulator panel) after every sample. Expected numbers come from the behaviour
 * written in the block's docs (threshold, tap beat), not from its code. The emulator follows IS v1.2; the
 * chip's pin polarity is UNVERIFIED (see output-led/codegen.ts).
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { createEmulator } from '@fxstudio/fxcore-core';
import { build, c, FS, IDLE, patch, type NodeSpec } from './harness.ts';

/** A patch with sound passing In -> Out and the given blocks beside it. */
function withLeds(extra: NodeSpec[], wires: Array<[string, string]> = []): PatchGraph {
  return patch(
    [['in', 'io.input'], ['out', 'io.output'], ...extra],
    [['in.l', 'out.l'], ['in.r', 'out.r'], ...wires],
  );
}

type Change = { at: number; set: Partial<ControlState> };

/** Run `n` samples of silence; returns the light states after each sample: [light 1, light 2] per sample. */
function lights(g: PatchGraph, n: number, changes: Change[] = []): Array<[boolean, boolean]> {
  const { image } = build(g);
  const e = createEmulator(FS);
  let state: ControlState = { ...IDLE };
  e.setControls(state);
  e.load(image);
  const zero = new Float32Array(1);
  const out = new Float32Array(1);
  const pending = [...changes].sort((a, b) => a.at - b.at);
  const res: Array<[boolean, boolean]> = [];
  for (let i = 0; i < n; i++) {
    while (pending.length && pending[0]!.at <= i) {
      state = { ...state, ...pending.shift()!.set };
      e.setControls(state);
    }
    e.process(zero, zero, out, out, 1);
    res.push(e.userOutputs());
  }
  return res;
}

const on = (xs: Array<[boolean, boolean]>, led: 0 | 1) => xs.map((x) => x[led]);
const fractionOn = (xs: boolean[]) => xs.filter(Boolean).length / xs.length;
/** Sample indexes where the light turns on. */
const risingEdges = (xs: boolean[]) => xs.flatMap((v, i) => (v && i > 0 && !xs[i - 1] ? [i] : []));

const shape = { curve: 'linear' as const, smoothingMs: 0, invert: false };
const led = (params: Record<string, ParamBinding> = {}): NodeSpec => ['led', 'output.led', params];

describe('output.led: follow a signal', () => {
  it('a fixed Signal lights light 1 at 100% and leaves it dark at 0%; light 2 is untouched', () => {
    expect(lights(withLeds([led()]), 10).every(([a, b]) => a && !b)).toBe(true);
    expect(lights(withLeds([led({ signal: c(0) })]), 10).every(([a, b]) => !a && !b)).toBe(true);
    // Exactly at the turn-on point counts as on; just below is off.
    expect(lights(withLeds([led({ signal: c(50) })]), 3)[2]).toEqual([true, false]);
    expect(lights(withLeds([led({ signal: c(49) })]), 3)[2]).toEqual([false, false]);
  });

  it('Light 2 drives the second user output; Invert swaps on and off', () => {
    expect(lights(withLeds([led({ led: c(2) })]), 5)[4]).toEqual([false, true]);
    expect(lights(withLeds([led({ led: c(2), invert: c(true) })]), 5)[4]).toEqual([false, false]);
    expect(lights(withLeds([led({ signal: c(0), invert: c(true) })]), 5)[4]).toEqual([true, false]);
  });

  it('two LED blocks light both lights independently', () => {
    const g = withLeds([
      ['a', 'output.led', { led: c(1), signal: c(0) }],
      ['b', 'output.led', { led: c(2), signal: c(100) }],
    ]);
    expect(lights(g, 5)[4]).toEqual([false, true]);
  });

  it('linked to footswitch 1, the light shows the switch (pressed = on), inverted shows the opposite', () => {
    const sw: ParamBinding = { kind: 'switch', index: 0, off: 0, on: 100 };
    // The chip debounces switches (SWDBRLD, header default 480 samples): give it 2000 samples to settle.
    const press: Change[] = [
      { at: 2000, set: { switches: [true, false, false, false, false] } },
      { at: 6000, set: { switches: [false, false, false, false, false] } },
    ];
    const x = on(lights(withLeds([led({ signal: sw })]), 9000, press), 0);
    expect(x[1999]).toBe(false);
    expect(x[5999]).toBe(true);
    expect(x[8999]).toBe(false);
    const inv = on(lights(withLeds([led({ signal: sw, invert: c(true) })]), 9000, press), 0);
    expect([inv[1999], inv[5999], inv[8999]]).toEqual([true, false, true]);
  });

  it('linked to knob 1, the light comes on once the knob passes the turn-on point', () => {
    const knob: ParamBinding = { kind: 'pot', index: 0, min: 0, max: 100, ...shape };
    const at = (p: number, threshold: number) =>
      lights(withLeds([led({ signal: knob, threshold: c(threshold) })]), 4000, [
        { at: 0, set: { pots: [p, 0, 0, 0, 0, 0] } },
      ])[3999]![0];
    expect([at(0.3, 50), at(0.45, 50), at(0.55, 50), at(0.9, 50)]).toEqual([false, false, true, true]);
    expect([at(0.75, 80), at(0.85, 80)]).toEqual([false, true]);
  });

  it('a knob resting on the turn-on point with a little noise does not flicker (1/64 hysteresis)', () => {
    // The pot reads 12 bits (DS_V1 p.21-22): positions 2047/4095 and 2049/4095 read one step below and above 50%.
    // Jiggling between them every 50 samples is a knob sitting on the point with one step of noise.
    const knob: ParamBinding = { kind: 'pot', index: 0, min: 0, max: 100, ...shape };
    const jiggle = (centre: number, n: number): Change[] =>
      Array.from({ length: n / 50 }, (_, k) => ({
        at: k * 50,
        set: { pots: [(centre + (k % 2 ? 1 : -1)) / 4095, 0, 0, 0, 0, 0] as ControlState['pots'] },
      }));
    const n = 8000;
    for (const [name, g] of [
      ['Turn-on point fixed at 50%', withLeds([led({ signal: knob, threshold: c(50) })])],
      [
        'Turn-on point on Pot 2 at 50%',
        withLeds([led({ signal: knob, threshold: { kind: 'pot', index: 1, min: 1, max: 99, ...shape } })]),
      ],
    ] as const) {
      const changes = jiggle(2048, n).map((ch) =>
        name.includes('Pot 2')
          ? { ...ch, set: { pots: [ch.set.pots![0], 0.5, 0, 0, 0, 0] as ControlState['pots'] } }
          : ch,
      );
      const x = on(lights(g, n, changes), 0);
      const flips = x.slice(1).filter((v, i) => v !== x[i]).length;
      console.log(
        `output.led follow, knob jiggling one step around 50% (${name}): ${flips} on/off changes in ${n} samples`,
      );
      expect(flips, name).toBeLessThanOrEqual(1);
    }
    // A fixed Signal against a Turn-on point on a pot jiggling around it: no flicker either.
    const thrPot: ParamBinding = { kind: 'pot', index: 0, min: 0, max: 100, ...shape };
    const y = on(lights(withLeds([led({ signal: c(50), threshold: thrPot })]), n, jiggle(2048, n)), 0);
    const yFlips = y.slice(1).filter((v, i) => v !== y[i]).length;
    console.log(`output.led follow, Signal 50% fixed, Turn-on point jiggling around it: ${yFlips} changes`);
    expect(yFlips).toBeLessThanOrEqual(1);
  });

  it('with hysteresis: on at the turn-on point, off again only 1/64 below it', () => {
    const knob: ParamBinding = { kind: 'pot', index: 0, min: 0, max: 100, ...shape };
    const pot = (at: number, v: number): Change => ({ at, set: { pots: [v, 0, 0, 0, 0, 0] } });
    const g = withLeds([led({ signal: knob, threshold: c(50) })]);
    // Up from 40% to 50.0% (reads 2048/4096): on. Back to 49%: still on (within 1/64 = 1.56%). 48%: off.
    const x = on(
      lights(g, 5000, [
        pot(0, 0.4),
        pot(1000, 2048 / 4095),
        pot(2000, 0.49),
        pot(3000, 0.484),
        pot(4000, 0.49),
      ]),
      0,
    );
    expect([x[999], x[1999], x[2999], x[3999], x[4999]]).toEqual([false, true, true, false, false]);
  });

  it('linked to a 2 Hz wobble (LFO), the light flashes twice a second, on for the top half', () => {
    const lfo: ParamBinding = { kind: 'lfo', shape: 'sine', rateHz: 2, min: 0, max: 100, ...shape };
    const x = on(lights(withLeds([led({ signal: lfo })]), 2 * FS), 0);
    expect(risingEdges(x)).toHaveLength(4); // 2 s at 2 Hz
    const gaps = risingEdges(x)
      .slice(1)
      .map((v, i) => v - risingEdges(x)[i]!);
    for (const gap of gaps) expect(Math.abs(gap - FS / 2)).toBeLessThan(10);
    expect(fractionOn(x)).toBeCloseTo(0.5, 2);
    // Turn-on point 80%: on once (sin + 1) / 2 reaches 0.8 (sin >= 0.6) and off again below 0.8 - 1/64 (sin < 0.56875,
    // the hysteresis): (pi - asin 0.6 - asin 0.56875) / (2 pi) of the time.
    const y = on(lights(withLeds([led({ signal: lfo, threshold: c(80) })]), 2 * FS), 0);
    expect(fractionOn(y)).toBeCloseTo(
      (Math.PI - Math.asin(0.6) - Math.asin(2 * (0.8 - 1 / 64) - 1)) / (2 * Math.PI),
      3,
    );
  });

  it('wired from a Switch block in toggle mode, each press flips the light', () => {
    const g = withLeds(
      [
        ['sw', 'control.switch', { index: c(2), mode: c('toggle') }],
        ['led', 'output.led', { led: c(2) }],
      ],
      [['sw.out', 'led.signal']],
    );
    const sw = (down: boolean): Partial<ControlState> => ({ switches: [false, down, false, false, false] });
    const x = on(
      lights(g, 12000, [
        { at: 1000, set: sw(true) },
        { at: 3000, set: sw(false) },
        { at: 6000, set: sw(true) },
        { at: 8000, set: sw(false) },
      ]),
      1,
    );
    expect([x[999], x[5999], x[11999]]).toEqual([false, true, false]);
  });
});

describe('output.led: blink with the tap tempo', () => {
  const tap = (at: number, down: boolean): Change => ({ at, set: { tap: down } });
  /** Taps (100-sample presses) at the given samples. */
  const taps = (...at: number[]) => at.flatMap((t) => [tap(t, true), tap(t + 100, false)]);

  it('stays dark before any taps', () => {
    expect(on(lights(withLeds([led({ mode: c('tap') })]), 20000), 0).some(Boolean)).toBe(false);
  });

  it('blinks once per tapped beat, lit for the first half, starting on the tap', () => {
    const beat = 24000; // 0.5 s at 48 kHz
    const x = on(lights(withLeds([led({ mode: c('tap') })]), 5 * beat, taps(1000, 1000 + beat)), 0);
    const edges = risingEdges(x);
    // The first tap restarts the count (TAPTEMPO still 0, so it stays dark); the second tap sets the beat.
    expect(edges[0]).toBe(1000 + beat);
    for (let i = 1; i < edges.length; i++) expect(edges[i]! - edges[i - 1]!).toBe(beat);
    expect(edges.length).toBe(4);
    const oneBeat = x.slice(edges[1]!, edges[2]!);
    expect(oneBeat.filter(Boolean).length).toBe(beat / 2);
    expect(oneBeat.slice(0, beat / 2).every(Boolean)).toBe(true);
  });

  it('a new tap restarts the blink; tapping faster speeds it up', () => {
    const x = on(lights(withLeds([led({ mode: c('tap') })]), 100000, taps(1000, 25000, 43000)), 0);
    const edges = risingEdges(x);
    // Beat 24000 from the second tap; the third tap comes 18000 later, while the light is dark (second half of
    // the beat). The chip measures every tap against the one before, so the beat becomes 18000, and the
    // light comes on right at the tap instead of 6000 samples later.
    expect(x[42999]).toBe(false);
    expect(edges.slice(0, 2)).toEqual([25000, 43000]);
    const after = edges.filter((e) => e >= 43000);
    expect(after.length).toBe(4);
    for (let i = 1; i < after.length; i++) expect(after[i]! - after[i - 1]!).toBe(18000);
  });

  it('a lone tap after a long pause keeps the beat but restarts the blink on the tap', () => {
    // A blinking LED makes the program wait up to 2 s between taps (MAXTEMPO raised to 96000 samples at 48 kHz;
    // the header's 32767 would be 0.68 s). 140000 is 115000 after the last tap: longer than that, so the chip
    // treats it as a new first tap and keeps the 24000 beat (IS p.47-48). Without the restart the light would keep
    // its old rhythm (on at 121000 and 145000, dark at 140000, in the second half of a beat).
    const x = on(lights(withLeds([led({ mode: c('tap') })]), 170000, taps(1000, 25000, 140000)), 0);
    expect(x[139999]).toBe(false);
    expect(risingEdges(x)).toEqual([25000, 49000, 73000, 97000, 121000, 140000, 164000]);
  });

  it('inverted, it is dark for the first half of each beat', () => {
    const beat = 20000;
    const x = on(
      lights(withLeds([led({ mode: c('tap'), invert: c(true) })]), 4 * beat, taps(500, 500 + beat)),
      0,
    );
    const start = 500 + beat;
    expect(x.slice(start, start + beat / 2).some(Boolean)).toBe(false);
    expect(x.slice(start + beat / 2, start + beat).every(Boolean)).toBe(true);
  });
});
