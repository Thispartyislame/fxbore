import { describe, expect, it } from 'vitest';
import { BLOCKS, controlPot, ioInput, ioOutput, utilGain } from '../src/index.ts';
import { runCodegen } from './fakeCtx.ts';

// Codegen tests assert IR shape only (no emulator yet; semantics UNVERIFIED pending A1 review).

describe('block codegen snapshots', () => {
  it('io.input reads both channels', () => {
    expect(runCodegen(ioInput)).toMatchSnapshot();
  });

  it('io.output writes both channels', () => {
    expect(runCodegen(ioOutput)).toMatchSnapshot();
  });

  it('util.gain with a constant amount uses an immediate', () => {
    const lines = runCodegen(utilGain, { amount: 0.5 });
    expect(lines).toMatchSnapshot();
    expect(lines.some((l) => 'op' in l && l.op === 'multri')).toBe(true);
  });

  it('util.gain with a bound amount multiplies two registers', () => {
    const lines = runCodegen(utilGain, {}, ['amount']);
    expect(lines).toMatchSnapshot();
    expect(lines.some((l) => 'op' in l && l.op === 'multrr')).toBe(true);
  });

  it.each(['linear', 'log', 'antilog'])('control.pot %s taper', (taper) => {
    expect(runCodegen(controlPot, { index: 2, taper, min: 0.1, max: 0.9 })).toMatchSnapshot();
  });

  it('control.pot defaults skip the scale step and read the smoothed pot', () => {
    const lines = runCodegen(controlPot);
    expect(lines.filter((l) => 'op' in l).map((l) => ('op' in l ? l.op : ''))).toEqual(['cpy_cs', 'cpy_cc']);
    expect(lines).toContainEqual({ op: 'cpy_cs', args: [{ phys: 'ACC32' }, { phys: 'POT0_SMTH' }] });
  });

  it('control.pot raw reading and invert', () => {
    const lines = runCodegen(controlPot, { index: 5, smooth: false, invert: true });
    expect(lines).toContainEqual({ op: 'cpy_cs', args: [{ phys: 'ACC32' }, { phys: 'POT5' }] });
    expect(lines).toContainEqual({ op: 'multri', args: [{ phys: 'ACC32' }, { imm: -1 }] });
    expect(lines).toContainEqual({ op: 'addsi', args: [{ phys: 'ACC32' }, { imm: 1 }] });
  });

  it('every block codegen is deterministic', () => {
    for (const def of BLOCKS.values()) {
      expect(runCodegen(def)).toEqual(runCodegen(def));
    }
  });

  it('BLOCKS is keyed by type and sorted', () => {
    const keys = [...BLOCKS.keys()];
    expect(keys).toEqual([...keys].sort());
    for (const [k, d] of BLOCKS) expect(d.type).toBe(k);
    expect(keys).toEqual(['control.pot', 'io.input', 'io.output', 'util.gain']);
  });

  it('port ids are unique per block', () => {
    for (const def of BLOCKS.values()) {
      const ids = [...def.inputs, ...def.outputs].map((p) => p.id);
      expect(new Set(def.inputs.map((p) => p.id)).size).toBe(def.inputs.length);
      expect(new Set(def.outputs.map((p) => p.id)).size).toBe(def.outputs.length);
      expect(ids.length).toBeGreaterThan(0);
    }
  });
});
