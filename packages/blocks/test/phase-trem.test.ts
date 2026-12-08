// Codegen unit tests for the phaser's 8 stages and Speed range and the tremolo's Square shape. The sound of each
// is checked in the emulator in packages/graph/test/audio/phaser-tremolo.test.ts.
import { describe, expect, it } from 'vitest';
import { BLOCKS } from '../src/index.ts';
import { phaserRateShift } from '../src/mod-phaser/codegen.ts';
import { SQUARE_FULL_SCALE } from '../src/mod-tremolo/codegen.ts';
import { ops, run } from './fakeCtx.ts';

const phaser = BLOCKS.get('mod.phaser')!;
const tremolo = BLOCKS.get('mod.tremolo')!;
const lfoF = (hz: number) => (2 * Math.PI * hz) / 48000;
const count = (xs: string[], op: string) => xs.filter((x) => x === op).length;
const ACC = { phys: 'ACC32' };

describe('mod.phaser: 8 stages', () => {
  it('8 fixed stages: 8 all-pass pairs on 8 MREGs, no choice code', () => {
    const r = run(phaser, { stages: '8' });
    const o = ops(r.lines);
    expect(count(o, 'apma')).toBe(8);
    expect(count(o, 'apmb')).toBe(8);
    expect(r.resources.filter((x) => x.cls === 'mreg')).toHaveLength(8);
    expect(count(o, 'xor')).toBe(0);
  });

  it('Stages on a control: all 8 stages run, 3 zone boundaries, 4 taps, 3 picks', () => {
    const o = ops(run(phaser, {}, ['stages']).lines);
    expect(count(o, 'apma')).toBe(8);
    expect(count(o, 'sra')).toBe(1 + 3); // headroom shift + one per zone boundary
    expect(count(o, 'xor')).toBe(2 * 3);
    expect(count(o, 'and')).toBe(3);
  });
});

describe('mod.phaser: Speed range', () => {
  it('Normal (the default) leaves fixed-Speed code unchanged: a header preset, no instructions', () => {
    const def = run(phaser, { rate: 0.5 });
    expect(def.presets).toEqual([{ sym: 'n::lfo.F', value: lfoF(0.5), format: 'S.31' }]);
    expect(ops(def.lines)).toEqual(ops(run(phaser, { rate: 0.5, range: 'normal' }).lines));
  });

  it('Fast with a fixed Speed presets 4x the LFO rate, still no instructions', () => {
    const r = run(phaser, { rate: 0.5, range: 'fast' });
    expect(r.presets).toEqual([{ sym: 'n::lfo.F', value: lfoF(2), format: 'S.31' }]);
    expect(ops(r.lines)).toEqual(ops(run(phaser, { rate: 0.5 }).lines));
  });

  it('Fast at the top Speed (5 Hz) gives 20 Hz, the top of the LFO design range (DS_V1 p.13-14)', () => {
    expect(run(phaser, { rate: 5, range: 'fast' }).presets[0]!.value).toBeCloseTo(lfoF(20), 12);
  });

  it('Speed on a control scales by the 5 Hz coefficient x 2^k and shifts by k (Normal) or k - 2 (Fast)', () => {
    const k = phaserRateShift(48000);
    expect(k).toBe(10);
    const imm = { imm: lfoF(5) * 2 ** k };
    const normal = run(phaser, {}, ['rate']).lines;
    expect(normal).toContainEqual({ op: 'multri', args: [{ sym: 'n::param.rate' }, imm] });
    expect(normal).toContainEqual({ op: 'sra', args: [ACC, { imm: k }] });
    const fast = run(phaser, { range: 'fast' }, ['rate']).lines;
    expect(fast).toContainEqual({ op: 'sra', args: [ACC, { imm: k - 2 }] });
    // The shift keeps the immediate inside S.15 at every supported rate.
    for (const fs of [24000, 32000, 44100, 48000, 96000])
      expect(lfoF(5) * (48000 / fs) * 2 ** phaserRateShift(fs)).toBeLessThan(0.98);
  });

  it('Range on a control with a fixed Speed: Normal XOR Fast and Fast preset, AND + XOR pick', () => {
    const r = run(phaser, { rate: 0.5 }, ['range']);
    const bits = (v: number) => Math.trunc(v * (2 ** 31 - 1)) >>> 0;
    expect(r.presets).toContainEqual({
      sym: 'n::rangeXor',
      value: (bits(lfoF(0.5)) ^ bits(lfoF(2))) >>> 0,
      format: 'int',
    });
    expect(r.presets).toContainEqual({ sym: 'n::rangeFast', value: lfoF(2), format: 'S.31' });
    expect(r.presets).toContainEqual({ sym: 'n::lfo.F', value: lfoF(0.5), format: 'S.31' });
    expect(r.lines).toContainEqual({ op: 'and', args: [{ sym: 'n::rangeXor' }, { sym: 'n::range1' }] });
  });

  it('Range and Speed both on controls: ANDI mask, 2 then SRAR picks the extra 2-bit shift', () => {
    const o = ops(run(phaser, {}, ['rate', 'range']).lines);
    expect(o).toContain('andi');
    expect(o).toContain('srar');
  });
});

describe('mod.tremolo: Shape', () => {
  it('Smooth (the default) is unchanged', () => {
    expect(run(tremolo, {}).lines).toEqual(run(tremolo, { shape: 'sine' }).lines);
    expect(ops(run(tremolo, {}).lines)).toEqual([
      'cpy_cs',
      'multri',
      'addsi',
      'multri',
      'multrr',
      'subs',
      'cpy_cc',
    ]);
  });

  it('Square: the LFO sign as a mask (SRA 31), AND with the input, depth, subtract', () => {
    expect(ops(run(tremolo, { shape: 'square', depth: 60 }).lines)).toEqual([
      'cpy_cs',
      'sra',
      'and',
      'multri',
      'subs',
      'cpy_cc',
    ]);
  });

  it('Square at a fixed 100%: no depth multiply, so the off half is exactly in - in = 0', () => {
    expect(ops(run(tremolo, { shape: 'square', depth: 100 }).lines)).toEqual([
      'cpy_cs',
      'sra',
      'and',
      'subs',
      'cpy_cc',
    ]);
  });

  it('Square with Depth on a control: the depth saturates at full, so the off half is exactly in - in', () => {
    const r = run(tremolo, { shape: 'square' }, ['depth']);
    expect(ops(r.lines)).toEqual([
      'multri',
      'sls',
      'inv',
      'cpy_cc',
      'cpy_cs',
      'sra',
      'and',
      'multrr',
      'neg',
      'subs',
      'cpy_cc',
    ]);
    expect(r.lines).toContainEqual({
      op: 'multri',
      args: [{ sym: 'n::param.depth' }, { imm: SQUARE_FULL_SCALE }],
    });
    // What the official assembler makes of the immediate (truncation, ADR-012): exactly 16392 / 32768.
    expect(Math.floor(Math.trunc(SQUARE_FULL_SCALE * (2 ** 31 - 1)) / 65536)).toBe(16392);
    // The top of a pot (4095/4096) times 1 + 2^-11 passes 1.0, so SLS saturates it to full depth.
    expect((4095 / 4096) * (1 + 2 ** -11)).toBeGreaterThan(1);
    expect((4094 / 4096) * (1 + 2 ** -11)).toBeLessThan(1);
  });

  it('Shape on a control: both shapes computed, one picked (XOR, AND, XOR)', () => {
    const r = run(tremolo, {}, ['shape']);
    const o = ops(r.lines);
    expect(count(o, 'xor')).toBe(2);
    expect(count(o, 'and')).toBe(2); // the square mask and the pick
    expect(r.resources.filter((x) => x.cls === 'coreReg')).toHaveLength(2);
  });
});
