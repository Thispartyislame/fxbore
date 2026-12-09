/**
 * Orchestrator's recipe checks: every example pedal on disk matches its generator, loads cleanly, fits the chip,
 * and does what its description promises, measured on the real pipeline (lower -> compile -> assemble -> emulator).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { loadProjectWithInfo, lower, saveProject, validateGraph } from '@fxstudio/graph';
import { compile, createEmulator, toolchain } from '@fxstudio/fxcore-core';
import { RECIPES } from '../src/recipes.ts';

const DIR = fileURLToPath(new URL('../recipes/', import.meta.url));
const FS = 48000;

function load(rel: string): PatchGraph {
  const r = loadProjectWithInfo(readFileSync(DIR + rel, 'utf8'), BLOCKS);
  expect(r.diagnostics, rel).toEqual([]);
  expect(r.readOnly, rel).toBe(false);
  expect(
    validateGraph(r.project.patch, BLOCKS).filter((d) => d.severity === 'error'),
    rel,
  ).toEqual([]);
  return r.project.patch;
}

function build(g: PatchGraph) {
  const lowered = lower(g, BLOCKS);
  expect(lowered.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const c = compile(lowered.ir);
  expect(c.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const a = toolchain.assemble(c.asm.lines.map((l) => l.text).join('\n'));
  expect(a.image).toBeDefined();
  return { report: c.report, image: a.image! };
}

function render(g: PatchGraph, input: Float32Array, pots: number[], switches: boolean[]) {
  const e = createEmulator(FS);
  e.load(build(g).image);
  e.reset();
  e.setControls({ pots: pots as never, switches: switches as never, tap: false, enabled: true });
  const l = new Float32Array(input.length),
    r = new Float32Array(input.length);
  e.process(input, new Float32Array(input.length), l, r, input.length);
  return { l, r };
}
const sine = (hz: number, amp: number, secs: number) =>
  Float32Array.from({ length: FS * secs }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / FS));
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! ** 2;
  return Math.sqrt(s / (to - from));
};
/** Per-5 ms RMS envelope, from `from`. */
const envelope = (x: Float32Array, from: number) => {
  const w = FS / 200,
    e: number[] = [];
  for (let i = from; i + w <= x.length; i += w) e.push(rms(x, i, i + w));
  return e;
};

describe('recipes on disk', () => {
  if (process.env.WRITE_RECIPES)
    for (const [rel, text] of Object.entries(RECIPES)) writeFileSync(DIR + rel, text);
  for (const [rel, text] of Object.entries(RECIPES)) {
    it(`${rel} matches the generator, loads cleanly, round-trips and fits the chip`, () => {
      expect(existsSync(DIR + rel)).toBe(true);
      expect(readFileSync(DIR + rel, 'utf8')).toBe(text);
      const g = load(rel);
      const again = loadProjectWithInfo(saveProject(loadProjectWithInfo(text, BLOCKS).project), BLOCKS);
      expect(again.project.patch).toEqual(g);
      const { report } = build(g);
      for (const [k, used] of Object.entries(report.used)) {
        if (report.unknown?.includes(k as never)) continue;
        expect(used, `${rel}: ${k}`).toBeLessThanOrEqual(
          report.available[k as keyof typeof report.available],
        );
      }
    });
  }
  it('index.json lists every recipe file, each with a title and a summary', () => {
    const index = JSON.parse(readFileSync(DIR + 'index.json', 'utf8')) as Array<{
      id: string;
      title: string;
      file: string;
      summary: string;
      controls: Array<{ control: string; does: string }>;
    }>;
    expect(index.map((r) => r.file).sort()).toEqual(Object.keys(RECIPES).sort());
    for (const r of index) {
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.summary.length).toBeGreaterThan(0);
      expect(r.controls.length).toBeGreaterThan(0);
    }
  });
  it("each recipe's controls list names exactly the pots and switches its patch uses", () => {
    const index = JSON.parse(readFileSync(DIR + 'index.json', 'utf8')) as Array<{
      file: string;
      controls: Array<{ control: string }>;
    }>;
    for (const r of index) {
      const g = load(r.file);
      const used = new Set<string>();
      for (const n of g.nodes) {
        for (const b of Object.values(n.params)) {
          if (b.kind === 'pot') used.add(`Pot ${b.index + 1}`);
          if (b.kind === 'switch') used.add(`Switch ${b.index + 1}`);
        }
        const ix = n.params.index;
        if (ix?.kind === 'const' && n.type === 'control.pot') used.add(`Pot ${ix.value}`);
        if (ix?.kind === 'const' && n.type === 'control.switch') used.add(`Switch ${ix.value}`);
      }
      const listed = new Set(r.controls.map((c) => c.control).filter((c) => /^(Pot|Switch) \d$/.test(c)));
      expect([...listed].sort(), r.file).toEqual([...used].sort());
    }
  });
});

describe('Awkward Teen Phase', () => {
  const g = () => load('awkward-teen-phase.fxstudio');
  const x = sine(440, 0.25, 2);
  // Pots 1-6 (0..1): phaser speed, phaser depth, trem speed, trem depth, phaser feedback, unused.
  const POTS = [0.3, 1, 0.5, 1, 0.3, 0];

  it('Switch 1 off: no tremolo, the output is exactly the phaser on its own', () => {
    const full = g();
    // The same phaser wired straight to the output: what Switch 1 off must sound like.
    const phaserOnly: PatchGraph = {
      ...full,
      nodes: full.nodes.filter((n) => n.id !== 'trem' && n.id !== 'mix'),
      edges: [
        ...full.edges.filter((e) => e.from.node === 'in'),
        { id: 'p-l', from: { node: 'phaser', port: 'out' }, to: { node: 'out', port: 'l' } },
        { id: 'p-r', from: { node: 'phaser', port: 'out' }, to: { node: 'out', port: 'r' } },
      ],
    };
    const off = render(full, x, POTS, [false, false, false, false, false]).l;
    const ref = render(phaserOnly, x, POTS, [false, false, false, false, false]).l;
    let d = 0;
    for (let i = 0; i < off.length; i++) d = Math.max(d, Math.abs(off[i]! - ref[i]!));
    expect(rms(ref, FS / 2)).toBeGreaterThan(0.01);
    expect(d).toBeLessThan(1e-3);
  });

  it('Switch 1 on with trem depth at full: the sound is chopped (a deep dip every cycle)', () => {
    const { l } = render(g(), x, POTS, [true, false, false, false, false]);
    const env = envelope(l, FS / 2);
    const hi = Math.max(...env),
      lo = Math.min(...env);
    expect(20 * Math.log10(hi / Math.max(lo, 1e-9))).toBeGreaterThan(30);
  });

  it('Switch 1 on: a square tremolo, silent about half the time and full level the rest', () => {
    const { l } = render(g(), x, POTS, [true, false, false, false, false]);
    const off = render(g(), x, POTS, [false, false, false, false, false]).l;
    // Count samples that are silent (< -100 dBFS) where the phaser alone is clearly sounding.
    let silent = 0,
      same = 0,
      n = 0;
    for (let i = FS / 2; i < l.length; i++) {
      if (Math.abs(off[i]!) < 0.01) continue;
      n++;
      if (Math.abs(l[i]!) < 1e-5) silent++;
      else if (Math.abs(l[i]! - off[i]!) < 1e-3) same++;
    }
    expect(silent / n).toBeGreaterThan(0.4);
    expect(silent / n).toBeLessThan(0.6);
    // The rest are the eased edges (2 ms 10-90 %, ADR-028), counted until the fade is below -100 dBFS:
    // measured 4.5 % of samples.
    expect((silent + same) / n).toBeGreaterThan(0.93);
  });

  it('Switch 2 (fast) and Switch 3 (8 stages) each change the sound', () => {
    const base = render(g(), x, POTS, [false, false, false, false, false]).l;
    const diff = (y: Float32Array) => {
      let d = 0;
      for (let i = FS / 2; i < y.length; i++) d += (y[i]! - base[i]!) ** 2;
      return Math.sqrt(d / (y.length - FS / 2));
    };
    expect(diff(render(g(), x, POTS, [false, true, false, false, false]).l)).toBeGreaterThan(0.01);
    expect(diff(render(g(), x, POTS, [false, false, true, false, false]).l)).toBeGreaterThan(0.01);
  });

  it('the output is the same on Left and Right (mono pedal sound on both jacks)', () => {
    const { l, r } = render(g(), x, POTS, [true, false, false, false, false]);
    expect(Array.from(r)).toEqual(Array.from(l));
  });
});
