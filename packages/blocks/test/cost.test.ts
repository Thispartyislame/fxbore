import { describe, expect, it } from 'vitest';
import type { BlockDef } from '@fxstudio/contracts';
import { BLOCKS } from '../src/index.ts';
import { ops, run, type FakeRun } from './fakeCtx.ts';

/**
 * `BlockDef.cost` is the palette's worst-case estimate (contracts: "static worst-case estimate"). Check it
 * against what codegen really asks for at 48 kHz, over every variant: defaults, every enum/bool option, the ends
 * of every number range, and every bindable param bound (with each enum option). Core registers count the
 * block's own allocations plus one per output wire; binding shapes added by lowering are not in `cost`.
 */
function variants(def: BlockDef): FakeRun[] {
  const out: FakeRun[] = [run(def)];
  const bindable = def.params.filter((p) => p.bindable).map((p) => p.id);
  const enums = def.params.flatMap((p): Array<Record<string, string | boolean>> =>
    p.kind === 'enum'
      ? (p.options ?? []).map((o) => ({ [p.id]: o.value }))
      : p.kind === 'bool'
        ? [{ [p.id]: true }, { [p.id]: false }]
        : [],
  );
  for (const v of enums) out.push(run(def, v), run(def, v, bindable));
  for (const p of def.params) {
    if (p.kind !== 'number') continue;
    for (const v of [p.min!, p.max!]) {
      out.push(run(def, { [p.id]: v }));
      out.push(run(def, { [p.id]: v }, bindable));
      for (const e of enums) out.push(run(def, { ...e, [p.id]: v }), run(def, { ...e, [p.id]: v }, bindable));
    }
  }
  out.push(run(def, {}, bindable));
  // Each bindable param alone, and all but one (some combinations need a helper register only then, e.g. the
  // compressor's constant release next to a controlled attack).
  for (const id of bindable) {
    out.push(run(def, {}, [id]));
    out.push(
      run(
        def,
        {},
        bindable.filter((x) => x !== id),
      ),
    );
  }
  // Every bool flipped at once (e.g. both phase flips of util.pan), unbound and bound.
  const flipped = Object.fromEntries(
    def.params.filter((p) => p.kind === 'bool').map((p) => [p.id, !(p.default as boolean)]),
  );
  out.push(run(def, flipped), run(def, flipped, bindable));
  // ... and with each enum option (e.g. output.led: tap mode and inverted is its longest code).
  for (const e of enums) out.push(run(def, { ...flipped, ...e }), run(def, { ...flipped, ...e }, bindable));
  return out;
}

function usage(r: FakeRun, outputs: number) {
  return {
    instructions: ops(r.lines).length,
    coreRegs: r.resources.filter((x) => x.cls === 'coreReg').length + outputs,
    delayWords: r.resources.filter((x) => x.cls === 'delay').reduce((s, x) => s + (x.size ?? 0), 0),
    mregs: r.resources.filter((x) => x.cls === 'mreg').length,
    sineLfos: r.resources.filter((x) => x.cls === 'sineLfo').length,
    rampLfos: r.resources.filter((x) => x.cls === 'rampLfo').length,
  };
}

describe('block cost is an honest worst case', () => {
  for (const def of BLOCKS.values()) {
    it(def.type, () => {
      const worst = variants(def)
        .map((r) => usage(r, def.outputs.length))
        .reduce((a, b) => ({
          instructions: Math.max(a.instructions, b.instructions),
          coreRegs: Math.max(a.coreRegs, b.coreRegs),
          delayWords: Math.max(a.delayWords, b.delayWords),
          mregs: Math.max(a.mregs, b.mregs),
          sineLfos: Math.max(a.sineLfos, b.sineLfos),
          rampLfos: Math.max(a.rampLfos, b.rampLfos),
        }));
      const cost = def.cost;
      expect({
        instructions: cost.instructions ?? 0,
        coreRegs: cost.coreRegs ?? 0,
        delayWords: cost.delayWords ?? 0,
        mregs: cost.mregs ?? 0,
        sineLfos: cost.sineLfos ?? 0,
        rampLfos: cost.rampLfos ?? 0,
      }).toEqual(worst);
    });
  }
});
