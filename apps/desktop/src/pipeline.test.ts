/**
 * The editor's real pipeline, end to end in Node: graph -> services.compilePatch (lower, compile, assemble)
 * -> simImage -> A1's emulator, i.e. exactly what the simulator transport hands to the audio engine.
 */
import { describe, expect, it } from 'vitest';
import type { PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { createEmulator, toolchain } from '@fxstudio/fxcore-core';
import {
  compilePatch,
  isUnknown,
  simImage,
  simStatusFor,
  silentImage,
  type CompileResult,
} from './services.ts';
import { createPatchStore } from './store/patchStore.ts';
import { FXCORE_EMULATOR_FACTORY } from './audio/factory.ts';

const RATE = 48000;

function store() {
  return createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });
}

/** Input -> Gain -> Output (left), Gain at `db`. */
function gainGraph(db: number): PatchGraph {
  const s = store().getState;
  const i = s().addNode('io.input', { x: 0, y: 0 });
  const g = s().addNode('util.gain', { x: 200, y: 0 });
  const o = s().addNode('io.output', { x: 400, y: 0 });
  s().connect({ node: i, port: 'l' }, { node: g, port: 'in' });
  s().connect({ node: g, port: 'out' }, { node: o, port: 'l' });
  s().setParam(g, 'amount', db);
  return s().graph;
}

/** Run `n` samples of a sine (amplitude `amp`, 1 kHz) through the image on the real emulator. */
function runSine(r: CompileResult, amp: number, n = 4800) {
  const emu = FXCORE_EMULATOR_FACTORY.create(RATE);
  emu.load(simImage(r));
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  for (let k = 0; k < n; k++) inL[k] = amp * Math.sin((2 * Math.PI * 1000 * k) / RATE);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  emu.process(inL, inR, outL, outR, n);
  return { inL, outL, outR };
}

const peak = (a: Float32Array) => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

describe('graph -> compile -> assemble -> emulator', () => {
  it('produces real, assemblable code with no placeholder text', () => {
    const r = compilePatch(gainGraph(0));
    const text = r.asm.lines.map((l) => l.text).join('\n');
    expect(text).toMatch(/cpy_cs\s+r\d+,\s*in0/);
    expect(text).toMatch(/cpy_sc\s+out0,/);
    expect(text).not.toMatch(/placeholder/i);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.image).not.toBeNull();
    expect(r.image!.instructions.length).toBe(r.report.used.instructions);
    // Our services assemble exactly the text the code pane shows.
    const again = toolchain.assemble(text);
    expect(again.image?.digest).toBe(r.image!.digest);
    expect(r.sim).toEqual({ ok: true });
  });

  it('a sine through a -6 dB Gain comes out at half amplitude', () => {
    const r = compilePatch(gainGraph(-6));
    const { inL, outL } = runSine(r, 0.8);
    expect(peak(inL)).toBeCloseTo(0.8, 3);
    expect(Math.abs(peak(outL) - 0.4)).toBeLessThan(1e-3);
    // Sample by sample, not just the peak: out = in * 10^(-6/20).
    const k = 10 ** (-6 / 20);
    let worst = 0;
    for (let i = 0; i < inL.length; i++) worst = Math.max(worst, Math.abs(outL[i]! - inL[i]! * k));
    expect(worst).toBeLessThan(1e-4);
  });

  it('reports the time budget as unknown, never as a number', () => {
    const { report } = compilePatch(gainGraph(0));
    expect(isUnknown(report, 'insclks')).toBe(true);
    expect(isUnknown(report, 'instructions')).toBe(false);
    expect(report.used.instructions).toBeGreaterThan(0);
  });

  it('folds hidden control nodes into the block that owns them (ADR-014)', () => {
    const s = store().getState;
    const i = s().addNode('io.input', { x: 0, y: 0 });
    const g = s().addNode('util.gain', { x: 200, y: 0 });
    const o = s().addNode('io.output', { x: 400, y: 0 });
    s().connect({ node: i, port: 'l' }, { node: g, port: 'in' });
    s().connect({ node: g, port: 'out' }, { node: o, port: 'l' });
    const graph: PatchGraph = {
      ...s().graph,
      nodes: s().graph.nodes.map((n) =>
        n.id === g
          ? {
              ...n,
              params: {
                amount: {
                  kind: 'pot',
                  index: 0,
                  min: -24,
                  max: 0,
                  curve: 'linear',
                  smoothingMs: 0,
                  invert: false,
                },
              },
            }
          : n,
      ),
    };
    const r = compilePatch(graph);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const origins = new Set(r.asm.lines.flatMap((l) => (l.origin ? [l.origin.nodeId] : [])));
    expect([...origins].some((id) => id.includes('#'))).toBe(false);
    expect(Object.keys(r.report.byNode).some((id) => id.includes('#'))).toBe(false);
    // The pot's code is highlighted under the Gain block, and reads POT0.
    const gainText = r.asm.lines.filter((l) => l.origin?.nodeId === g).map((l) => l.text.toLowerCase());
    expect(gainText.some((t) => t.includes('pot0'))).toBe(true);
  });

  it('an over-budget patch has no program, a beginner message, and the simulator stays silent', () => {
    const s = store().getState;
    const i = s().addNode('io.input', { x: 0, y: 0 });
    let prev = { node: i, port: 'l' };
    for (let k = 0; k < 5; k++) {
      const t = s().addNode('mod.tremolo', { x: 200 * (k + 1), y: 0 });
      s().connect(prev, { node: t, port: 'in' });
      prev = { node: t, port: 'out' };
    }
    const o = s().addNode('io.output', { x: 1400, y: 0 });
    s().connect(prev, { node: o, port: 'l' });
    const r = compilePatch(s().graph);
    const err = r.diagnostics.find((d) => d.code === 'RES_SINE_LFOS_FULL');
    expect(err?.message).toMatch(/run out of wobble generators/);
    expect(r.image).toBeNull();
    expect(r.sim.ok).toBe(false);
    // Silence, not the dry signal.
    const { outL, outR } = runSine(r, 0.8, 512);
    expect(peak(outL)).toBe(0);
    expect(peak(outR)).toBe(0);
  });

  it('never throws on a graph that fails to lower', () => {
    const s = store().getState;
    s().addNode('util.gain', { x: 0, y: 0 });
    const broken: PatchGraph = {
      ...s().graph,
      nodes: [...s().graph.nodes, { ...s().graph.nodes[0]!, id: 'x', type: 'no.such.block' }],
    };
    const r = compilePatch(broken);
    expect(r.image).toBeNull();
    expect(r.diagnostics.some((d) => d.severity === 'error' && d.message.length > 0)).toBe(true);
  });

  it('the silent program really is silent after a running program', () => {
    const emu = createEmulator(RATE);
    const r = compilePatch(gainGraph(0));
    emu.load(r.image!);
    const n = 256;
    const inL = new Float32Array(n).fill(0.5);
    const out = [new Float32Array(n), new Float32Array(n)] as const;
    emu.process(inL, inL, out[0], out[1], n);
    expect(peak(out[0])).toBeGreaterThan(0.4);
    emu.load(silentImage());
    emu.process(inL, inL, out[0], out[1], n);
    expect(peak(out[0]) + peak(out[1])).toBe(0);
  });

  it('a program the emulator refuses is reported plainly and played as silence', () => {
    const a = toolchain.assemble('.mem pd 1024\npitch rmp0|l1024|xf0, pd\n');
    expect(a.image).toBeDefined();
    const sim = simStatusFor(a.image!, []);
    expect(sim.ok).toBe(false);
    if (sim.ok) return;
    expect(sim.reason).toBe('unsupported');
    expect(sim.message).toMatch(/can't play this patch yet/);
    expect(sim.detail).toMatch(/PITCH/);
    const r: CompileResult = { ...compilePatch(gainGraph(0)), image: a.image!, sim };
    expect(simImage(r).digest).toBe(silentImage().digest);
  });
});
