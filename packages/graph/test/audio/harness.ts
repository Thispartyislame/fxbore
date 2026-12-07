/**
 * Runs a patch the way the app does: the real `lower` -> `compile` -> our assembler -> the emulator
 * (`runProgram` from `@fxstudio/fxcore-core`, package root only). Used by the per-block audio assertions (brief §5 gate 5).
 * The emulator is functional and follows IS v1.2; hardware parity is UNVERIFIED (no captures yet).
 */
import { expect } from 'vitest';
import type { ControlState, GraphNode, ParamBinding, PatchGraph, ProgramImage } from '@fxstudio/contracts';
import type { ControlChange } from '@fxstudio/fxcore-core';
import { BLOCKS } from '@fxstudio/blocks';
import { compile, runProgram, toolchain } from '@fxstudio/fxcore-core';
import { addNode, connect, createGraph, lower } from '../../src/index.ts';

export const FS = 48000;

export const c = (value: number | string | boolean): ParamBinding => ({ kind: 'const', value });

export type NodeSpec = [id: string, type: string, params?: Record<string, ParamBinding>];

/** Build a graph from nodes and `a.port -> b.port` wires (wires into param ports become wire bindings). */
export function patch(nodes: NodeSpec[], wires: Array<[string, string]>): PatchGraph {
  let g = createGraph('audio-test', 'Audio test');
  for (const [id, type, params] of nodes) {
    const def = BLOCKS.get(type);
    if (!def) throw new Error(`unknown block ${type}`);
    const n: GraphNode = {
      id,
      type,
      typeVersion: def.version,
      position: { x: 0, y: 0 },
      params: params ?? {},
    };
    g = addNode(g, n);
  }
  for (const [a, b] of wires) {
    const [fn, fp] = a.split('.') as [string, string];
    const [tn, tp] = b.split('.') as [string, string];
    g = connect(g, { node: fn, port: fp }, { node: tn, port: tp }, BLOCKS);
  }
  return g;
}

/** In.l -> block.in -> Out.l, and In.r -> Out.r. */
export function chain(type: string, params: Record<string, ParamBinding> = {}): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['b.out', 'out.l'],
      ['in.r', 'out.r'],
    ],
  );
}

/** lower -> compile -> assemble, failing the test on any error. Returns the image and the assembly text. */
export function build(g: PatchGraph): { image: ProgramImage; asm: string } {
  const lowered = lower(g, BLOCKS);
  expect(lowered.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const r = compile(lowered.ir);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const asm = r.asm.lines.map((l) => l.text).join('\n') + '\n';
  const a = toolchain.assemble(asm, { name: 'audio-test' });
  if (!a.image) throw new Error(`did not assemble: ${a.diagnostics.map((d) => d.message).join('; ')}`);
  return { image: a.image, asm };
}

export const IDLE: ControlState = {
  pots: [0, 0, 0, 0, 0, 0],
  switches: [false, false, false, false, false],
  tap: false,
  enabled: true,
};

export interface RunOpts {
  n: number;
  left?: (i: number) => number;
  right?: (i: number) => number;
  /** Control changes, applied before sample `at`. Sorted by `at`. */
  controls?: Array<{ at: number; set: Partial<ControlState> }>;
}

/** Run `n` samples; returns the two output channels as plain numbers. */
export function run(g: PatchGraph, o: RunOpts): { l: number[]; r: number[] } {
  const { image } = build(g);
  const inL = Float32Array.from({ length: o.n }, (_, i) => (o.left ? o.left(i) : 0));
  const inR = Float32Array.from({ length: o.n }, (_, i) => (o.right ? o.right(i) : 0));
  // runProgram (A1) takes whole control states; accumulate the partial changes into them.
  let state: ControlState = { ...IDLE };
  const changes: ControlChange[] = [{ at: 0, controls: state }];
  for (const ev of [...(o.controls ?? [])].sort((a, b) => a.at - b.at)) {
    state = { ...state, ...ev.set };
    changes.push({ at: ev.at, controls: state });
  }
  const [l, r] = runProgram(image, [inL, inR], changes, o.n, { sampleRate: g.globals.sampleRate });
  return { l: [...l], r: [...r] };
}

export const sine =
  (hz: number, amp = 0.5) =>
  (i: number): number =>
    amp * Math.sin((2 * Math.PI * hz * i) / FS);

export function rms(xs: number[]): number {
  return Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);
}

export const db = (ratio: number): number => 20 * Math.log10(ratio);

/** The same patch at another sample rate (`globals.sampleRate`, which lowering hands to every block's codegen). */
export function atRate(g: PatchGraph, fs: number): PatchGraph {
  return { ...g, globals: { ...g.globals, sampleRate: fs } };
}

/** Sine at `hz` for a patch running at `fs`. */
export const sineAt =
  (hz: number, amp: number, fs: number) =>
  (i: number): number =>
    amp * Math.sin((2 * Math.PI * hz * i) / fs);

/**
 * Steady-state gain in dB of a block at `hz`, measured over whole periods after a settle time, at the patch's
 * own sample rate.
 */
export function gainDb(g: PatchGraph, hz: number, amp = 0.5): number {
  const fs = g.globals.sampleRate;
  const period = fs / hz;
  const settle = Math.ceil(fs * 0.1);
  const len = Math.round(period * Math.max(1, Math.round((fs * 0.1) / period)));
  const { l } = run(g, { n: settle + len, left: sineAt(hz, amp, fs) });
  const ref = Array.from({ length: len }, (_, i) => sineAt(hz, amp, fs)(settle + i));
  return db(rms(l.slice(settle)) / rms(ref));
}

export const last = (xs: number[]): number => xs[xs.length - 1] as number;
