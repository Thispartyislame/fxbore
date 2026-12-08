/**
 * Every block's generated code must be accepted by the official assembler (ADR-012) and give the same bytes as
 * ours. For each block: defaults, every enum/bool option, numeric extremes, and all bindable params wired from
 * knobs, built with the real `lower` and `compile` (both delay styles), at 48 kHz and again at other rates. Runs only where dotnet and the official
 * FXCoreCmdAsm are installed (never in GitHub CI); outputs are cached under $FXCORE_REFERENCE_DIR/a2-compile-cache.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BlockDef, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { compile, diffHex, toolchain } from '@fxstudio/fxcore-core';
import { lower } from '../../src/index.ts';
import { c, patch, type NodeSpec } from './harness.ts';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const REFERENCE_DIR = env['FXCORE_REFERENCE_DIR'] ?? '/home/user/docs/reference';
const OFFICIAL_ASM =
  env['FXCORE_OFFICIAL_ASM'] ?? `${REFERENCE_DIR}/official-tools-2026.1/FXCore/FXCoreCmdAsm.dll`;
const HAVE_OFFICIAL =
  existsSync(OFFICIAL_ASM) && spawnSync('dotnet', ['--list-runtimes'], { encoding: 'utf8' }).status === 0;
const CACHE = `${REFERENCE_DIR}/a2-compile-cache`;

/** A patch that uses `def` once: audio inputs from In, audio output to Out, control output heard via a Mixer. */
function blockPatch(
  def: BlockDef,
  params: Record<string, ParamBinding>,
  boundFromPots: string[],
): PatchGraph {
  const nodes: NodeSpec[] = [
    ['in', 'io.input'],
    ['b', def.type, params],
    ['out', 'io.output'],
  ];
  const wires: Array<[string, string]> = [];
  if (def.type === 'io.input' || def.type === 'io.output') {
    return patch(
      [
        ['in', 'io.input'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'out.l'],
        ['in.r', 'out.r'],
      ],
    );
  }
  def.inputs
    .filter((p) => p.type === 'audio')
    .forEach((p, i) => wires.push([i % 2 ? 'in.r' : 'in.l', `b.${p.id}`]));
  const outp = def.outputs[0];
  if (!outp) {
    // No outputs (output.led): the sound passes In -> Out beside it.
    wires.push(['in.l', 'out.l'], ['in.r', 'out.r']);
  } else if (outp.type === 'audio') {
    wires.push([`b.${outp.id}`, 'out.l']);
    if (def.outputs[1]?.type === 'audio') wires.push([`b.${def.outputs[1].id}`, 'out.r']);
  } else {
    nodes.push(['m', 'util.mixer']);
    wires.push(['in.l', 'm.wet'], [`b.${outp.id}`, 'm.mix'], ['m.out', 'out.l']);
  }
  boundFromPots.forEach((pid, i) => {
    nodes.push([`k${i}`, 'control.pot', { index: c((i % 6) + 1) }]);
    wires.push([`k${i}.out`, `b.${pid}`]);
  });
  return patch(nodes, wires);
}

function variants(def: BlockDef): Array<{ name: string; graph: PatchGraph }> {
  const out: Array<{ name: string; graph: PatchGraph }> = [];
  const add = (name: string, params: Record<string, ParamBinding>, bound: string[] = []) =>
    out.push({ name: `${def.type}-${name}`, graph: blockPatch(def, params, bound) });
  add('defaults', {});
  for (const p of def.params) {
    if (p.kind === 'enum') for (const o of p.options ?? []) add(`${p.id}-${o.value}`, { [p.id]: c(o.value) });
    if (p.kind === 'bool') for (const v of [true, false]) add(`${p.id}-${v}`, { [p.id]: c(v) });
    if (p.kind === 'number') for (const v of [p.min!, p.max!]) add(`${p.id}-${v}`, { [p.id]: c(v) });
  }
  const bindable = def.params.filter((p) => p.bindable).map((p) => p.id);
  if (bindable.length) add('bound', {}, bindable);
  // Each setting on a pot by itself: some code paths exist only then (e.g. the compressor's preset MREG for a
  // constant release next to a controlled attack).
  if (bindable.length > 1) for (const id of bindable) add(`bound-${id}`, {}, [id]);
  // Every enum option with every bool flipped, unbound and bound (e.g. output.led tap mode, inverted).
  const flipped = Object.fromEntries(
    def.params.filter((p) => p.kind === 'bool').map((p) => [p.id, c(!(p.default as boolean))]),
  );
  if (Object.keys(flipped).length)
    for (const p of def.params.filter((x) => x.kind === 'enum'))
      for (const o of p.options ?? []) {
        add(`${p.id}-${o.value}-flipped`, { ...flipped, [p.id]: c(o.value) });
        if (bindable.length)
          add(`${p.id}-${o.value}-flipped-bound`, { ...flipped, [p.id]: c(o.value) }, bindable);
      }
  // Codegen depends on the sample rate (coefficients, delay lengths, and which code path a coefficient needs,
  // e.g. filter.shelf above fs / 4): every variant again at 32 kHz, and the defaults at 24 and 44.1 kHz.
  const at = (fs: number, v: { name: string; graph: PatchGraph }) => ({
    name: `${v.name}@${fs}`,
    graph: { ...v.graph, globals: { ...v.graph.globals, sampleRate: fs } },
  });
  return [...out, ...out.map((v) => at(32000, v)), at(24000, out[0]!), at(44100, out[0]!)];
}

/**
 * Binding shapes with their own code paths in lowering: Speed's emitRateShape on every curve, inverted, and with
 * a narrow span (ADDI, ADDSI -1.0, SRA), times and rates on tap tempo (ADR-023: P and 1/P, clamped; the
 * MAXTEMPO write), a Tap Tempo block wired into a time and a rate, and all of it at 32 and 96 kHz.
 */
function shapeVariants(): Array<{ name: string; graph: PatchGraph }> {
  const pot = (
    min: number,
    max: number,
    curve: 'linear' | 'log' | 'antilog',
    invert: boolean,
  ): ParamBinding => ({
    kind: 'pot',
    index: 0,
    min,
    max,
    curve,
    smoothingMs: 0,
    invert,
  });
  const tap = (min: number, max: number): ParamBinding => ({
    kind: 'tap',
    min,
    max,
    curve: 'linear',
    smoothingMs: 0,
    invert: false,
  });
  const one = (type: string, params: Record<string, ParamBinding>): PatchGraph =>
    patch(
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
  const out: Array<{ name: string; graph: PatchGraph }> = [];
  for (const [type, max] of [
    ['mod.tremolo', 20],
    ['mod.flanger', 5],
    ['mod.phaser', 5],
  ] as const)
    for (const curve of ['linear', 'log', 'antilog'] as const)
      for (const invert of [false, true]) {
        out.push({
          name: `${type}-speed-${curve}-${invert}`,
          graph: one(type, { rate: pot(0.05, max, curve, invert) }),
        });
        out.push({
          name: `${type}-speed-narrow-${curve}-${invert}`,
          graph: one(type, { rate: pot(1, 1.5, curve, invert) }),
        });
      }
  out.push({ name: 'time.comb-tap', graph: one('time.comb', { time: tap(1, 25) }) });
  out.push({ name: 'dyn.compressor-tap', graph: one('dyn.compressor', { release: tap(10, 2000) }) });
  out.push({ name: 'time.delay-tap', graph: one('time.delay', { time: tap(1, 600) }) });
  out.push({ name: 'time.delay-tap-narrow', graph: one('time.delay', { time: tap(200, 300) }) });
  for (const [type, max] of [
    ['mod.tremolo', 20],
    ['mod.vibrato', 20],
    ['mod.chorus', 20],
    ['mod.flanger', 5],
    ['mod.phaser', 5],
  ] as const) {
    out.push({ name: `${type}-speed-tap`, graph: one(type, { rate: tap(0.05, max) }) });
    out.push({ name: `${type}-speed-tap-narrow`, graph: one(type, { rate: tap(1, 3) }) });
  }
  out.push({ name: 'filter.dcblock-tap', graph: one('filter.dcblock', { freq: tap(5, 80) }) });
  const wiredTap = (type: string, port: string, rangeMs?: number): PatchGraph =>
    patch(
      [
        ['in', 'io.input'],
        ['tap', 'control.tap', rangeMs === undefined ? {} : { range: c(rangeMs) }],
        ['b', type],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['tap.out', `b.${port}`],
        ['b.out', 'out.l'],
      ],
    );
  out.push({ name: 'control.lfo-tap', graph: wiredLfo() });
  out.push({ name: 'wired-tap-delay', graph: wiredTap('time.delay', 'time') });
  out.push({ name: 'wired-tap-delay-short', graph: wiredTap('time.delay', 'time', 300) });
  out.push({ name: 'wired-tap-tremolo', graph: wiredTap('mod.tremolo', 'rate') });
  out.push({ name: 'wired-tap-tremolo-longest', graph: wiredTap('mod.tremolo', 'rate', 20000) });
  out.push({ name: 'wired-tap-tremolo-depth', graph: wiredTap('mod.tremolo', 'depth') });
  const at = (fs: number) => (v: { name: string; graph: PatchGraph }) => ({
    name: `${v.name}@${fs}`,
    graph: { ...v.graph, globals: { ...v.graph.globals, sampleRate: fs } },
  });
  return [...out, ...out.map(at(32000)), ...out.filter((v) => /tap/.test(v.name)).map(at(96000))];

  function wiredLfo(): PatchGraph {
    return patch(
      [
        ['in', 'io.input'],
        ['lfo', 'control.lfo', { rate: tap(0.05, 20) }],
        ['g', 'util.gain'],
        ['out', 'io.output'],
        ['led', 'output.led', { mode: c('tap') }],
      ],
      [
        ['in.l', 'g.in'],
        ['lfo.out', 'g.amount'],
        ['g.out', 'out.l'],
      ],
    );
  }
}

function runOfficial(dir: string, name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('dotnet', [OFFICIAL_ASM, '-a', `${name}.fxc`], { cwd: dir, timeout: 60000 }, () => resolve());
  });
}

/**
 * Cache files are named by program name plus a hash of the source, so runs from different checkouts sharing
 * the reference dir never overwrite each other's files mid-run (that happened while two worktrees tested
 * different versions of the same block). A file whose name matches always holds that exact source.
 */
function cacheName(name: string, src: string): string {
  return `${name}-${createHash('sha256').update(src).digest('hex').slice(0, 12)}`;
}

async function assembleOfficial(programs: Map<string, string>): Promise<Map<string, string | null>> {
  mkdirSync(CACHE, { recursive: true });
  const files = new Map([...programs].map(([name, src]) => [name, cacheName(name, src)] as const));
  const todo: string[] = [];
  for (const [name, src] of programs) {
    const file = files.get(name)!;
    if (existsSync(`${CACHE}/${file}.lst`) && readFileSync(`${CACHE}/${file}.fxc`, 'utf8') === src) continue;
    writeFileSync(`${CACHE}/${file}.fxc`, src);
    todo.push(file);
  }
  let next = 0;
  const worker = async () => {
    while (next < todo.length) await runOfficial(CACHE, todo[next++] as string);
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const res = new Map<string, string | null>();
  for (const [name, file] of files) {
    const p = `${CACHE}/${file}.hex`;
    const hex = existsSync(p) ? readFileSync(p, 'utf8') : '';
    res.set(name, hex.trim() ? hex : null);
  }
  return res;
}

describe('every block variant is accepted by the official assembler, byte-identical to ours', () => {
  if (!HAVE_OFFICIAL) {
    it.skip(`official assembler or dotnet not found (${OFFICIAL_ASM})`, () => {});
    return;
  }
  it('all blocks', { timeout: 900_000 }, async () => {
    const programs = new Map<string, string>();
    for (const vs of [...[...BLOCKS.values()].map(variants), shapeVariants()]) {
      for (const v of vs) {
        const lowered = lower(v.graph, BLOCKS);
        expect(
          lowered.diagnostics.filter((d) => d.severity === 'error'),
          v.name,
        ).toEqual([]);
        for (const style of ['mem', 'address'] as const) {
          const r = compile(lowered.ir, { delayStyle: style });
          expect(
            r.diagnostics.filter((d) => d.severity === 'error'),
            v.name,
          ).toEqual([]);
          const key = `${v.name}.${style}`.replace(/[^A-Za-z0-9_.-]/g, '_');
          programs.set(key, r.asm.lines.map((l) => l.text).join('\n') + '\n');
        }
      }
    }
    const official = await assembleOfficial(programs);
    const problems: string[] = [];
    let identical = 0;
    for (const [key, src] of programs) {
      const theirs = official.get(key) ?? null;
      if (theirs === null) {
        problems.push(`${key}: rejected by the official assembler (see ${CACHE}/${cacheName(key, src)}.lst)`);
        continue;
      }
      const ours = toolchain.assemble(src, { name: key });
      if (!ours.image) {
        problems.push(`${key}: our assembler rejected it`);
        continue;
      }
      if (diffHex(theirs, toolchain.toHex(ours.image)).identical) identical++;
      else problems.push(`${key}: hex differs`);
    }
    console.log(`A2 official parity: ${programs.size} programs, ${identical} byte-identical`);
    expect(problems).toEqual([]);
    expect(identical).toBe(programs.size);
  });
});
