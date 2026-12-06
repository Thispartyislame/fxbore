/**
 * Runs a patch the way the app does: the real `lower` -> `compile` -> our assembler -> the emulator
 * (`@fxstudio/fxcore-core`, package root only). Used by the per-block audio assertions (brief §5 gate 5).
 * The emulator is functional and follows IS v1.2; hardware parity is UNVERIFIED (no captures yet).
 */
import { expect } from 'vitest';
import type { ControlState, GraphNode, ParamBinding, PatchGraph, ProgramImage } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { compile, createEmulator, toolchain } from '@fxstudio/fxcore-core';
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
  const e = createEmulator(FS);
  e.load(image);
  let state: ControlState = { ...IDLE };
  e.setControls(state);
  const inL = Float32Array.from({ length: o.n }, (_, i) => (o.left ? o.left(i) : 0));
  const inR = Float32Array.from({ length: o.n }, (_, i) => (o.right ? o.right(i) : 0));
  const outL = new Float32Array(o.n);
  const outR = new Float32Array(o.n);
  const events = [...(o.controls ?? [])].sort((a, b) => a.at - b.at);
  let pos = 0;
  const advance = (to: number) => {
    const k = to - pos;
    if (k <= 0) return;
    e.process(
      inL.subarray(pos, to),
      inR.subarray(pos, to),
      outL.subarray(pos, to),
      outR.subarray(pos, to),
      k,
    );
    pos = to;
  };
  for (const ev of events) {
    advance(Math.min(o.n, ev.at));
    state = { ...state, ...ev.set };
    e.setControls(state);
  }
  advance(o.n);
  return { l: [...outL], r: [...outR] };
}

export const sine =
  (hz: number, amp = 0.5) =>
  (i: number): number =>
    amp * Math.sin((2 * Math.PI * hz * i) / FS);

export function rms(xs: number[]): number {
  return Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);
}

export const db = (ratio: number): number => 20 * Math.log10(ratio);

/** Steady-state gain in dB of a block at `hz`, measured over whole periods after a settle time. */
export function gainDb(g: PatchGraph, hz: number, amp = 0.5): number {
  const period = FS / hz;
  const settle = Math.ceil(FS * 0.1);
  const len = Math.round(period * Math.max(1, Math.round((FS * 0.1) / period)));
  const { l } = run(g, { n: settle + len, left: sine(hz, amp) });
  const ref = Array.from({ length: len }, (_, i) => sine(hz, amp)(settle + i));
  return db(rms(l.slice(settle)) / rms(ref));
}

export const last = (xs: number[]): number => xs[xs.length - 1] as number;
