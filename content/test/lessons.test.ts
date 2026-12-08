/**
 * Orchestrator's lesson checks (brief §4.6, §5 gates 8-9, "no guesses"):
 * every lesson's text, targets and goals match the real blocks, every "show me" solution satisfies its goal,
 * no goal is already met when its step starts, and what each step's text promises is measured on the real
 * pipeline (lower -> compile -> assemble -> emulator).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GoalCheck, LessonScript, PatchGraph, ProjectFile } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { loadProjectWithInfo, lower, saveProject, validateGraph } from '@fxstudio/graph';
import { compile, createEmulator, toolchain } from '@fxstudio/fxcore-core';
import { CLIPS, renderClip } from '@fxstudio/audio';
import { CONTENT_PATCHES } from '../src/patches.ts';

const DIR = fileURLToPath(new URL('../lessons/', import.meta.url));
const FS = 48000;
/** data-tour ids the app renders (apps/desktop/src/components); node:/edge: targets are checked separately. */
const UI_TARGETS = new Set([
  'canvas',
  'inspector',
  'palette',
  'lessons-menu',
  'transport',
  'transport.play',
  'tab-code',
  'tab-resources',
  'tab-sim',
]);

function load(rel: string): ProjectFile {
  const r = loadProjectWithInfo(readFileSync(DIR + rel, 'utf8'), BLOCKS);
  expect(r.diagnostics, rel).toEqual([]);
  expect(r.readOnly, rel).toBe(false);
  expect(
    validateGraph(r.project.patch, BLOCKS).filter((d) => d.severity === 'error'),
    rel,
  ).toEqual([]);
  return r.project;
}

function sections(md: string): Set<string> {
  return new Set([...md.matchAll(/^## (\S+)\s*$/gm)].map((m) => m[1]!));
}

/** Independent re-implementation of the GoalCheck semantics in contracts/lessons.ts (aliases unused so far). */
function met(c: GoalCheck, g: PatchGraph, auditioned: boolean): boolean {
  switch (c.kind) {
    case 'auditioned':
      return auditioned;
    case 'hasNode':
      return g.nodes.some((n) => n.type === c.type);
    case 'hasEdge': {
      if (
        g.edges.some(
          (e) =>
            e.from.node === c.from.node &&
            e.from.port === c.from.port &&
            e.to.node === c.to.node &&
            e.to.port === c.to.port,
        )
      )
        return true;
      const b = g.nodes.find((n) => n.id === c.to.node)?.params[c.to.port];
      return b?.kind === 'wire' && b.from.node === c.from.node && b.from.port === c.from.port;
    }
    case 'param': {
      const n = g.nodes.find((x) => x.id === c.node);
      const b = n?.params[c.param];
      if (!n || b?.kind !== 'const') return false;
      const v = b.value;
      if (c.equals !== undefined) return JSON.stringify(v) === JSON.stringify(c.equals);
      if (typeof v !== 'number') return false;
      return (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max);
    }
    case 'binding':
      return (g.nodes.find((n) => n.id === c.node)?.params[c.param]?.kind ?? 'const') === c.bindingKind;
    case 'all':
      return c.checks.every((x) => met(x, g, auditioned));
    case 'any':
      return c.checks.some((x) => met(x, g, auditioned));
    case 'not':
      return !met(c.check, g, auditioned);
  }
}

/** Static checks that a goal refers to things that exist and values the UI can reach. */
function checkGoalRefs(c: GoalCheck, g: PatchGraph, where: string): void {
  if (c.kind === 'all' || c.kind === 'any') return c.checks.forEach((x) => checkGoalRefs(x, g, where));
  if (c.kind === 'not') return checkGoalRefs(c.check, g, where);
  if (c.kind === 'hasNode') return void expect(BLOCKS.has(c.type), where).toBe(true);
  if (c.kind === 'param' || c.kind === 'binding') {
    const n = g.nodes.find((x) => x.id === c.node);
    expect(n, `${where}: node ${c.node}`).toBeDefined();
    const p = BLOCKS.get(n!.type)!.params.find((x) => x.id === c.param);
    expect(p, `${where}: param ${c.param}`).toBeDefined();
    if (c.kind === 'param') {
      if (c.equals !== undefined && p!.options)
        expect(
          p!.options.map((o) => o.value),
          where,
        ).toContain(c.equals);
      if (c.min !== undefined) expect(c.min, `${where}: min reachable`).toBeLessThanOrEqual(p!.max!);
      if (c.max !== undefined) expect(c.max, `${where}: max reachable`).toBeGreaterThanOrEqual(p!.min!);
    } else expect(p!.bindable, `${where}: bindable`).toBe(true);
  }
}

// ---------- audio on the real pipeline ----------
interface Render {
  out: Float32Array;
}
function render(g: PatchGraph, input: Float32Array, pots: number[] = [0, 0, 0, 0, 0, 0]): Render {
  const lowered = lower(g, BLOCKS);
  expect(lowered.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const c = compile(lowered.ir);
  expect(c.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const a = toolchain.assemble(c.asm.lines.map((l) => l.text).join('\n'));
  expect(a.image).toBeDefined();
  const e = createEmulator(FS);
  e.load(a.image!);
  e.reset();
  e.setControls({
    pots: pots as never,
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
  });
  const out = new Float32Array(input.length),
    r = new Float32Array(input.length);
  e.process(input, new Float32Array(input.length), out, r, input.length);
  return { out };
}
const sine = (hz: number, amp: number, secs = 1) =>
  Float32Array.from({ length: FS * secs }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / FS));
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! ** 2;
  return Math.sqrt(s / (to - from));
};
const peak = (x: Float32Array, from = 0) => {
  let m = 0;
  for (let i = from; i < x.length; i++) m = Math.max(m, Math.abs(x[i]!));
  return m;
};
const db = (r: number) => 20 * Math.log10(r);
/** Energy outside the fundamental (simple DFT at the harmonics), as a fraction: total harmonic distortion. */
function thd(x: Float32Array, hz: number, from: number): number {
  const amp = (k: number) => {
    let re = 0,
      im = 0;
    for (let i = from; i < x.length; i++) {
      const w = (2 * Math.PI * k * hz * i) / FS;
      re += x[i]! * Math.cos(w);
      im += x[i]! * Math.sin(w);
    }
    return Math.hypot(re, im);
  };
  const f = amp(1);
  let h = 0;
  for (let k = 2; k <= 9; k++) h += amp(k) ** 2;
  return Math.sqrt(h) / f;
}
/** Per-10ms RMS envelope. */
const envelope = (x: Float32Array, from: number) => {
  const w = FS / 100,
    e: number[] = [];
  for (let i = from; i + w <= x.length; i += w) e.push(rms(x, i, i + w));
  return e;
};

const patch = (rel: string) => load(rel).patch;

describe('content patches on disk', () => {
  if (process.env.WRITE_LESSON_PATCHES)
    for (const [rel, text] of Object.entries(CONTENT_PATCHES)) writeFileSync(DIR + rel, text);
  for (const [rel, text] of Object.entries(CONTENT_PATCHES)) {
    it(`${rel} matches the generator, loads cleanly and round-trips`, () => {
      expect(existsSync(DIR + rel)).toBe(true);
      const disk = readFileSync(DIR + rel, 'utf8');
      expect(disk).toBe(text);
      expect(saveProject(load(rel))).toBe(disk);
    });
  }
});

const lessons = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();

describe('every lesson is consistent with the real blocks and UI', () => {
  it('finds the lessons', () => expect(lessons.length).toBeGreaterThanOrEqual(8));
  for (const f of lessons) {
    it(f, () => {
      const s = JSON.parse(readFileSync(DIR + f, 'utf8')) as LessonScript;
      expect(s.id + '.json').toBe(f);
      const md = readFileSync(DIR + s.markdown, 'utf8');
      const secs = sections(md);
      let g = s.startPatch ? patch(s.startPatch) : ({ nodes: [], edges: [] } as unknown as PatchGraph);
      let auditioned = false;
      for (const st of s.steps) {
        const where = `${s.id}/${st.id}`;
        expect(secs.has(st.textRef), `${where}: markdown section`).toBe(true);
        expect(st.hints.length, where).toBe(2);
        for (const a of st.actions) {
          if (a.kind === 'play')
            expect(
              CLIPS.map((c) => c.id),
              `${where}: clip`,
            ).toContain(a.source);
          if (a.kind === 'ghostBlock') expect(BLOCKS.has(a.type), `${where}: ghost block`).toBe(true);
          if (a.kind !== 'highlight') continue;
          if (a.target.startsWith('node:'))
            expect(
              g.nodes.map((n) => n.id),
              where,
            ).toContain(a.target.slice(5));
          else if (a.target.startsWith('edge:'))
            expect(
              g.edges.map((e) => e.id),
              where,
            ).toContain(a.target.slice(5));
          else expect(UI_TARGETS.has(a.target), `${where}: UI target ${a.target}`).toBe(true);
        }
        if (!st.goal) continue;
        checkGoalRefs(st.goal, g, where);
        expect(met(st.goal, g, auditioned), `${where}: goal must not already be met`).toBe(false);
        if (st.goal.kind === 'auditioned') {
          auditioned = true;
          continue;
        }
        expect(st.solution?.patch, `${where}: needs a "show me" patch`).toBeDefined();
        g = patch(st.solution!.patch!);
        expect(met(st.goal, g, auditioned), `${where}: solution satisfies goal`).toBe(true);
      }
    });
  }
});

describe('what the lessons promise is what the emulator plays', () => {
  it('u1-l2: -12 dB makes the wave a quarter of the size; 0 dB leaves it alone', () => {
    const x = sine(440, 0.25);
    const ref = rms(x, 4800);
    expect(db(rms(render(patch('patches/u1-gain.fxstudio'), x).out, 4800) / ref)).toBeCloseTo(0, 1);
    expect(db(rms(render(patch('patches/u1-gain-quiet.fxstudio'), x).out, 4800) / ref)).toBeCloseTo(-12, 0);
  });
  it('u1-l3: +12 dB chops a -6 dBFS wave flat (clipping); 0 dB does not', () => {
    const x = sine(220, 0.5);
    const clean = render(patch('patches/u1-gain.fxstudio'), x).out;
    const loud = render(patch('patches/u1-gain-loud.fxstudio'), x).out;
    expect(thd(clean, 220, 4800)).toBeLessThan(0.01);
    expect(peak(loud, 4800)).toBeGreaterThan(0.99); // hits the biggest number the chip holds
    expect(thd(loud, 220, 4800)).toBeGreaterThan(0.1);
  });
  it('u1-l4: Pot 1 up = about 12 dB louder, five-sixths up = as loud as before, down = almost silent', () => {
    // Quiet enough (-26 dBFS) that +12 dB does not clip, so the level reads cleanly.
    const x = sine(440, 0.05, 2),
      g = patch('patches/u1-knob-wired.fxstudio');
    const ref = rms(x, FS);
    const at = (pot: number) => db(rms(render(g, x, [pot, 0, 0, 0, 0, 0]).out, FS) / ref);
    expect(Math.abs(at(1) - 12)).toBeLessThan(0.5);
    expect(Math.abs(at(5 / 6))).toBeLessThan(0.5);
    expect(at(0)).toBeLessThan(-40);
  });
  it('u2-l1: Speed 10 Hz pulses ~10 times a second; Depth 100% reaches silence; Depth 0% does not wobble', () => {
    const x = sine(440, 0.25, 2);
    const fast = envelope(render(patch('patches/u2-tremolo-fast.fxstudio'), x).out, 4800);
    const dips = fast.filter(
      (v, i) => i > 0 && i < fast.length - 1 && v < fast[i - 1]! && v <= fast[i + 1]!,
    ).length;
    expect(dips / (fast.length * 0.01)).toBeGreaterThan(8);
    expect(dips / (fast.length * 0.01)).toBeLessThan(12);
    const deep = envelope(render(patch('patches/u2-tremolo-deep.fxstudio'), x).out, 4800);
    expect(Math.min(...deep) / Math.max(...deep)).toBeLessThan(0.1);
    const still = envelope(render(patch('patches/u2-tremolo-still.fxstudio'), x).out, 4800);
    expect(Math.min(...still) / Math.max(...still)).toBeGreaterThan(0.98);
  });
  it('u2-l2: the echo arrives after Time; Feedback 75% repeats it, each repeat quieter', () => {
    const imp = new Float32Array(FS * 2);
    imp[100] = 0.5;
    const at = (o: Float32Array, ms: number) => {
      const c = 100 + Math.round((ms * FS) / 1000);
      let m = 0;
      for (let i = c - 3; i <= c + 3; i++) m = Math.max(m, Math.abs(o[i]!));
      return m;
    };
    const short = render(patch('patches/u2-delay-short.fxstudio'), imp).out;
    expect(at(short, 100)).toBeGreaterThan(0.1);
    const rep = render(patch('patches/u2-delay-repeats.fxstudio'), imp).out;
    const e1 = at(rep, 500),
      e2 = at(rep, 1000);
    expect(e1).toBeGreaterThan(0.1);
    expect(e2 / e1).toBeGreaterThan(0.6);
    expect(e2 / e1).toBeLessThan(0.9);
    // Before the Feedback step, the block's default (35%) applies: the second echo is about a third of the first.
    const long = render(patch('patches/u2-delay-long.fxstudio'), imp).out;
    expect(at(long, 1000) / at(long, 500)).toBeGreaterThan(0.25);
    expect(at(long, 1000) / at(long, 500)).toBeLessThan(0.45);
  });
  it('u2-l3: low-pass 400 Hz turns down highs; high-pass 1 kHz turns down lows', () => {
    const lo = sine(100, 0.25),
      hi = sine(5000, 0.25);
    const dark = patch('patches/u2-tone-dark.fxstudio'),
      thin = patch('patches/u2-tone-thin.fxstudio');
    expect(db(rms(render(dark, hi).out, 4800) / rms(hi, 4800))).toBeLessThan(-10);
    expect(db(rms(render(dark, lo).out, 4800) / rms(lo, 4800))).toBeGreaterThan(-1);
    expect(db(rms(render(thin, lo).out, 4800) / rms(lo, 4800))).toBeLessThan(-10);
    expect(db(rms(render(thin, hi).out, 4800) / rms(hi, 4800))).toBeGreaterThan(-1);
  });
  it('u2-l4: Drive 0 dB is nearly clean, 30 dB is heavily distorted, Level -12 dB turns it down', () => {
    const x = sine(220, 0.25);
    const clean = render(patch('patches/u2-drive-clean.fxstudio'), x).out;
    const hot = render(patch('patches/u2-drive-hot.fxstudio'), x).out;
    const lvl = render(patch('patches/u2-drive-level.fxstudio'), x).out;
    expect(thd(clean, 220, 4800)).toBeLessThan(0.05);
    expect(thd(hot, 220, 4800)).toBeGreaterThan(0.15);
    expect(db(rms(lvl, 4800) / rms(hot, 4800))).toBeCloseTo(-6, 0); // level default is -6 dB, lesson sets -12
  });
  it('u1-l3 with the stock guitar loop: at 0 dB nothing hits the ceiling; at +9 dB the loud notes clip', () => {
    const riff = renderClip('guitar-riff', FS)[0]!;
    const atCeiling = (o: Float32Array) => o.filter((v) => Math.abs(v) > 0.999).length;
    const flat = render(patch('patches/u1-gain.fxstudio'), riff).out;
    expect(atCeiling(flat)).toBe(0);
    const nine = patch('patches/u1-gain-loud.fxstudio');
    const node = nine.nodes.find((n) => n.id === 'gain')!;
    node.params.amount = { kind: 'const', value: 9 }; // the lesson's threshold, not the +12 "show me" value
    expect(atCeiling(render(nine, riff).out)).toBeGreaterThan(100);
  });
});

describe('glossary', () => {
  it('has unique ids and every linked lesson exists', () => {
    const g = JSON.parse(
      readFileSync(fileURLToPath(new URL('../glossary.json', import.meta.url)), 'utf8'),
    ) as {
      terms: Array<{ id: string; short: string; lesson?: string; match: string[] }>;
    };
    const ids = g.terms.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of g.terms) {
      expect(t.short.length, t.id).toBeGreaterThan(20);
      expect(t.match.length, t.id).toBeGreaterThan(0);
      if (t.lesson) expect(lessons, `${t.id} -> ${t.lesson}`).toContain(t.lesson + '.json');
    }
  });
});
