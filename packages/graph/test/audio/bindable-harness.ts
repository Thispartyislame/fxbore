/**
 * Helpers for the "every setting can follow a pot" audio tests (BINDABILITY.md in @fxstudio/blocks).
 */
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { createEmulator } from '@fxstudio/fxcore-core';
import { build, FS, IDLE, patch, run, type RunOpts } from './harness.ts';

export const dbr = (d: number) => 10 ** (d / 20);
/** The chip reads a pot as 12 bits (DS_V1 p.21-22): position p reads round(p * 4095) / 4096. */
export const potReading = (p: number) => Math.round(p * 4095) / 4096;
export const maxAbsDiff = (a: number[], b: number[]) =>
  a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
export const rmsOf = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);
export const peakOf = (xs: number[]) => xs.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

/** Pot `index` (0-based) as a sugar binding over min..max, linear, no smoothing. */
export const onPot = (index: number, min: number, max: number): ParamBinding => ({
  kind: 'pot',
  index: index as 0,
  min,
  max,
  curve: 'linear',
  smoothingMs: 0,
  invert: false,
});

/** Switch `index` (0-based) as a sugar binding: off / on values. */
export const onSwitch = (index: number, off: number, on: number): ParamBinding => ({
  kind: 'switch',
  index: index as 0,
  off,
  on,
});

/** Engineering value a linear pot binding gives at position p. */
export const atPot = (min: number, max: number, p: number) => min + (max - min) * potReading(p);

/** In.l -> block -> Out.l (In.r -> Out.r when `stereo`, through the block's second ports if it has them). */
export function chainOf(type: string, params: Record<string, ParamBinding>): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['b.out', 'out.l'],
    ],
  );
}

/** Run `n` samples of silence; returns light 1 after each sample (Emulator.userOutputs, see led-audio.test.ts). */
export function light1(g: PatchGraph, n: number, controls: RunOpts['controls'] = []): boolean[] {
  const { image } = build(g);
  const e = createEmulator(FS);
  let state: ControlState = { ...IDLE };
  const pending = [...(controls ?? [])].sort((a, b) => a.at - b.at);
  e.setControls(state);
  e.load(image);
  const zero = new Float32Array(1);
  const out = new Float32Array(1);
  const res: boolean[] = [];
  for (let i = 0; i < n; i++) {
    while (pending.length && pending[0]!.at <= i) {
      state = { ...state, ...pending.shift()!.set };
      e.setControls(state);
    }
    e.process(zero, zero, out, out, 1);
    res.push(e.userOutputs()[0]);
  }
  return res;
}

/** Pots 1..6 at the given positions from sample 0. */
export const pots = (...ps: number[]): RunOpts['controls'] => {
  const all = [0, 0, 0, 0, 0, 0].map((v, i) => ps[i] ?? v) as ControlState['pots'];
  return [{ at: 0, set: { pots: all } }];
};

/** Switches 1..5 from sample 0. */
export const switches = (...on: boolean[]): RunOpts['controls'] => {
  const all = [false, false, false, false, false].map((v, i) => on[i] ?? v) as ControlState['switches'];
  return [{ at: 0, set: { switches: all } }];
};

/**
 * Left output of `type` with `param` on Pot 1 (range min..max) at position p, and the same block with `param`
 * fixed at the value the pot gives there. Their difference shows the runtime mapping matches the constant one.
 */
export function boundVsConst(
  type: string,
  param: string,
  min: number,
  max: number,
  p: number,
  others: Record<string, ParamBinding>,
  o: Omit<RunOpts, 'controls'>,
  value: number = min + (max - min) * potReading(p),
): { bound: number[]; fixed: number[]; value: number } {
  const bound = run(chainOf(type, { ...others, [param]: onPot(0, min, max) }), { ...o, controls: pots(p) }).l;
  const fixed = run(chainOf(type, { ...others, [param]: { kind: 'const', value } }), o).l;
  return { bound, fixed, value };
}
