/**
 * Every setting on a pot or a switch (ADR-019): the binding model for choices and boosts, checked on its own and
 * on the real pipeline (store -> lower -> compile -> assemble -> A1's emulator).
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, ParamDef } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { compilePatch, simImage } from './services.ts';
import { createPatchStore } from './store/patchStore.ts';
import {
  choiceIndex,
  choiceOptions,
  clampRangeValue,
  defaultCurve,
  defaultRange,
  isBindable,
  isCappedWhenBound,
  isChoice,
  makeBinding,
  potZones,
  potZonesText,
  shortOptionLabel,
  sourcesFor,
} from './lib/binding.ts';
import { measureLoudness, sourceSamples } from './lib/loudness.ts';

const RATE = 48000;
const param = (type: string, id: string): ParamDef => BLOCKS.get(type)!.params.find((p) => p.id === id)!;
const svfMode = param('filter.svf', 'mode');
const phaserStages = param('mod.phaser', 'stages');
const shelfGain = param('filter.shelf', 'gain');
const gainAmount = param('util.gain', 'amount');
const flipLeft = param('util.pan', 'invertL');
const free = { pot: 1, switch: 0 };

describe('which settings can follow a pot or a switch', () => {
  it('every bindable param, choices included; fixed-only params stay fixed', () => {
    expect(isBindable(svfMode)).toBe(true);
    expect(isBindable(flipLeft)).toBe(true);
    expect(isBindable(shelfGain)).toBe(true);
    expect(isBindable(param('control.pot', 'index'))).toBe(false);
    expect(isBindable(param('control.pot', 'taper'))).toBe(false);
    for (const def of BLOCKS.values())
      for (const p of def.params) expect(isBindable(p), `${def.type}.${p.id}`).toBe(p.bindable);
  });

  it('a choice offers a pot or a switch; a number offers every source', () => {
    expect(isChoice(svfMode)).toBe(true);
    expect(isChoice(flipLeft)).toBe(true);
    expect(isChoice(shelfGain)).toBe(false);
    expect(sourcesFor(svfMode)).toEqual(['const', 'pot', 'switch']);
    expect(sourcesFor(shelfGain)).toEqual(['const', 'pot', 'switch', 'lfo', 'tap']);
  });
});

describe('bound ranges come from the block library', () => {
  it('boosts keep their range above 0 dB, Gain included (Steve)', () => {
    expect(defaultRange('filter.shelf', shelfGain)).toEqual({ min: -15, max: 12 });
    expect(defaultRange('dyn.drive', param('dyn.drive', 'drive'))).toEqual({ min: 0, max: 36 });
    expect(defaultRange('dyn.compressor', param('dyn.compressor', 'makeup'))).toEqual({ min: 0, max: 24 });
    expect(defaultRange('dyn.envelope', param('dyn.envelope', 'gain'))).toEqual({ min: 0, max: 30 });
    expect(defaultRange('util.gain', gainAmount)).toEqual({ min: -60, max: 12 });
    expect(isCappedWhenBound('util.gain', gainAmount)).toBe(false);
    expect(isCappedWhenBound('filter.shelf', shelfGain)).toBe(false);
  });

  it('typed range ends: boosts (Gain too) may go above 0 dB up to their top, a choice snaps to an option', () => {
    expect(clampRangeValue(shelfGain, 12, 'filter.shelf')).toBe(12);
    expect(clampRangeValue(shelfGain, 20, 'filter.shelf')).toBe(12);
    expect(clampRangeValue(shelfGain, -20, 'filter.shelf')).toBe(-15);
    expect(clampRangeValue(gainAmount, 6, 'util.gain')).toBe(6);
    expect(clampRangeValue(gainAmount, 20, 'util.gain')).toBe(12);
    expect(clampRangeValue(svfMode, 2.6, 'filter.svf')).toBe(3);
    expect(clampRangeValue(svfMode, 9, 'filter.svf')).toBe(3);
  });

  it('a pot on a dB level (Gain included) starts straight in dB', () => {
    expect(defaultCurve(shelfGain, 'filter.shelf')).toBe('linear');
    expect(defaultCurve(gainAmount, 'util.gain')).toBe('linear');
    expect(makeBinding('pot', shelfGain, undefined, 6, free, 'filter.shelf')).toMatchObject({
      kind: 'pot',
      index: 1,
      min: -15,
      max: 12,
      curve: 'linear',
    });
  });
});

describe('choices on a pot or a switch', () => {
  it('a pot spans every option, straight and unsmoothed', () => {
    expect(makeBinding('pot', svfMode, undefined, 'lowpass', free, 'filter.svf')).toEqual({
      kind: 'pot',
      index: 1,
      min: 0,
      max: 3,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    });
  });

  it('a switch starts with option 0 when off and option 1 when on (option indices)', () => {
    expect(makeBinding('switch', svfMode, undefined, 'lowpass', free, 'filter.svf')).toEqual({
      kind: 'switch',
      index: 0,
      off: 0,
      on: 1,
    });
    expect(makeBinding('switch', flipLeft, undefined, false, free, 'util.pan')).toMatchObject({
      off: 0,
      on: 1,
    });
  });

  it('back to a fixed value gives the option value back', () => {
    const pot = makeBinding('pot', svfMode, undefined, 'lowpass', free, 'filter.svf');
    expect(makeBinding('const', svfMode, pot, 'notch', free, 'filter.svf')).toEqual({
      kind: 'const',
      value: 'notch',
    });
    expect(makeBinding('const', flipLeft, pot, true, free, 'util.pan')).toEqual({
      kind: 'const',
      value: true,
    });
  });

  it('options, short labels and indices; a bool is Off / On', () => {
    expect(choiceOptions(flipLeft)).toEqual([
      { value: false, label: 'Off' },
      { value: true, label: 'On' },
    ]);
    expect(shortOptionLabel('Low-pass (keeps the lows)')).toBe('Low-pass');
    expect(shortOptionLabel('Off')).toBe('Off');
    expect(choiceIndex(svfMode, 'notch')).toBe(3);
    expect(choiceIndex(flipLeft, true)).toBe(1);
    expect(choiceIndex(svfMode, 'nonsense')).toBe(0);
  });

  it('says how the pot is split, in plain words, reversed when the binding is', () => {
    expect(potZonesText(svfMode, { index: 1, invert: false })).toBe(
      'Pot 2: first quarter Low-pass, second quarter Band-pass, third quarter High-pass, last quarter Notch.',
    );
    expect(potZonesText(phaserStages, { index: 0, invert: false })).toBe(
      'Pot 1: first quarter 2 stages, second quarter 4 stages, third quarter 6 stages, last quarter 8 stages.',
    );
    expect(potZones(flipLeft, true)).toEqual([
      { where: 'left half', label: 'On' },
      { where: 'right half', label: 'Off' },
    ]);
  });
});

/** Steady RMS (dBFS) of the 440 Hz test sine through In -> `type` -> Out, with `params` and `controls`. */
function chain(type: string, params: Record<string, ParamBinding>) {
  const s = createPatchStore({ defs: BLOCKS, validate: (g, f, t) => validateEdge(g, f, t, BLOCKS) });
  const st = s.getState;
  const i = st().addNode('io.input', { x: 0, y: 0 });
  const n = st().addNode(type, { x: 200, y: 0 });
  const o = st().addNode('io.output', { x: 400, y: 0 });
  st().connect({ node: i, port: 'l' }, { node: n, port: 'in' });
  st().connect({ node: n, port: 'out' }, { node: o, port: 'l' });
  for (const [k, b] of Object.entries(params)) st().setBinding(n, k, b);
  return { s, n };
}

const controls = (pot: number, sw = false): ControlState => ({
  pots: [0, pot, 0, 0, 0, 0],
  switches: [sw, false, false, false, false],
  tap: false,
  enabled: true,
});

function level(type: string, params: Record<string, ParamBinding>, c: ControlState) {
  const r = compilePatch(chain(type, params).s.getState().graph);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  expect(r.sim.ok).toBe(true);
  return {
    db: measureLoudness(simImage(r), sourceSamples('test:sine', RATE, 1), c, RATE).rmsDb,
    instr: r.report.used.instructions,
  };
}

describe('on the real pipeline', () => {
  // A 440 Hz sine through the Resonant Filter at 4 kHz: low-pass keeps it, high-pass removes most of it.
  const at4k: Record<string, ParamBinding> = { freq: { kind: 'const', value: 4000 } };

  it('Resonant Filter Type on Pot 2 picks the same sound as the fixed setting in each zone', () => {
    const bound = makeBinding('pot', svfMode, undefined, 'lowpass', free, 'filter.svf');
    const fixedLp = level('filter.svf', { ...at4k, mode: { kind: 'const', value: 'lowpass' } }, controls(0));
    const fixedHp = level('filter.svf', { ...at4k, mode: { kind: 'const', value: 'highpass' } }, controls(0));
    const potLow = level('filter.svf', { ...at4k, mode: bound }, controls(0));
    const potHp = level('filter.svf', { ...at4k, mode: bound }, controls(0.6));
    console.log(
      `svf type: fixed LP ${fixedLp.db.toFixed(2)} dB / HP ${fixedHp.db.toFixed(2)} dB; ` +
        `pot 0 ${potLow.db.toFixed(2)} dB, pot 0.6 ${potHp.db.toFixed(2)} dB; ` +
        `instructions ${fixedLp.instr} -> ${potLow.instr}`,
    );
    expect(potLow.instr).toBeGreaterThan(fixedLp.instr);
    expect(Math.abs(potLow.db - fixedLp.db)).toBeLessThan(0.01);
    expect(Math.abs(potHp.db - fixedHp.db)).toBeLessThan(0.01);
    expect(fixedLp.db - fixedHp.db).toBeGreaterThan(20);
  });

  it('Resonant Filter Type on Switch 1 (off High-pass, on Low-pass)', () => {
    const sw: ParamBinding = { kind: 'switch', index: 0, off: 2, on: 0 };
    const off = level('filter.svf', { ...at4k, mode: sw }, controls(0, false));
    const on = level('filter.svf', { ...at4k, mode: sw }, controls(0, true));
    console.log(`svf type on a switch: off ${off.db.toFixed(2)} dB, on ${on.db.toFixed(2)} dB`);
    expect(on.db - off.db).toBeGreaterThan(20);
  });

  it('Shelf Boost/Cut on a pot boosts above 0 dB at the top', () => {
    const bound = makeBinding('pot', shelfGain, undefined, 6, free, 'filter.shelf');
    // The 440 Hz sine sits inside the low shelf at its default corner, so it follows the boost.
    const corner: Record<string, ParamBinding> = { gain: bound };
    const up = level('filter.shelf', corner, controls(1));
    const flat = level('filter.shelf', { gain: { kind: 'const', value: 0 } }, controls(0));
    const down = level('filter.shelf', corner, controls(0));
    console.log(
      `shelf boost/cut on a pot: down ${down.db.toFixed(2)}, flat ${flat.db.toFixed(2)}, up ${up.db.toFixed(2)} dB`,
    );
    expect(up.db).toBeGreaterThan(flat.db + 1);
    expect(down.db).toBeLessThan(flat.db - 1);
  });

  it('wiring a Pot block into Type and unwiring it brings the last fixed choice back', () => {
    const { s, n } = chain('filter.svf', { mode: { kind: 'const', value: 'bandpass' } });
    const st = s.getState;
    const pot = st().addNode('control.pot', { x: 0, y: 200 });
    expect(st().connect({ node: pot, port: 'out' }, { node: n, port: 'mode' })).toBeNull();
    const wired = st().graph.nodes.find((x) => x.id === n)!.params.mode!;
    expect(wired).toMatchObject({ kind: 'wire', min: 0, max: 3 });
    expect(compilePatch(st().graph).sim.ok).toBe(true);
    st().removeElements([], [`${pot}.out->${n}.mode`]);
    expect(st().graph.nodes.find((x) => x.id === n)!.params.mode).toEqual({
      kind: 'const',
      value: 'bandpass',
    });
  });
});
