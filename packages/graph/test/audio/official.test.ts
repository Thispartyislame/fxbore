/**
 * Every block's generated code must be accepted by the official assembler (ADR-012) and give the same bytes as
 * ours. For each block: defaults, every enum/bool option, numeric extremes, and all bindable params wired from
 * knobs, built with the real `lower` and `compile` (both delay styles). Runs only where dotnet and the official
 * FXCoreCmdAsm are installed (never in GitHub CI); outputs are cached under $FXCORE_REFERENCE_DIR/a2-compile-cache.
 */
import { execFile, spawnSync } from 'node:child_process';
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
  const outp = def.outputs[0]!;
  if (outp.type === 'audio') {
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
  return out;
}

function runOfficial(dir: string, name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('dotnet', [OFFICIAL_ASM, '-a', `${name}.fxc`], { cwd: dir, timeout: 60000 }, () => resolve());
  });
}

async function assembleOfficial(programs: Map<string, string>): Promise<Map<string, string | null>> {
  mkdirSync(CACHE, { recursive: true });
  const todo: string[] = [];
  for (const [name, src] of programs) {
    const fxc = `${CACHE}/${name}.fxc`;
    if (existsSync(fxc) && readFileSync(fxc, 'utf8') === src && existsSync(`${CACHE}/${name}.lst`)) continue;
    writeFileSync(fxc, src);
    for (const ext of ['hex', 'lst'])
      if (existsSync(`${CACHE}/${name}.${ext}`)) writeFileSync(`${CACHE}/${name}.${ext}`, '');
    todo.push(name);
  }
  let next = 0;
  const worker = async () => {
    while (next < todo.length) await runOfficial(CACHE, todo[next++] as string);
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const res = new Map<string, string | null>();
  for (const name of programs.keys()) {
    const p = `${CACHE}/${name}.hex`;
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
    for (const def of BLOCKS.values()) {
      for (const v of variants(def)) {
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
        problems.push(`${key}: rejected by the official assembler (see ${CACHE}/${key}.lst)`);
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
