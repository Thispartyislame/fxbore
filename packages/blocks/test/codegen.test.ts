import { describe, expect, it } from 'vitest';
import type { IRLine } from '@fxstudio/contracts';
import {
  BLOCKS,
  boundRange,
  controlPot,
  controlSwitch,
  controlTap,
  dynDrive,
  filterOnepole,
  ioInput,
  ioOutput,
  isDbLevel,
  modChorus,
  modTremolo,
  normalizeBound,
  S15_MAX,
  timeDelay,
  utilGain,
  utilMixer,
} from '../src/index.ts';
import { ops, run, runCodegen } from './fakeCtx.ts';

// Codegen tests assert IR shape only (no emulator yet).

/** Every mnemonic documented in "FX Core Instruction Set" v1.2, pp.14-38. */
const IS_V12 = new Set(
  (
    'abs clracc64 addi add adds addsi sub subs sl slr sls slsr sr srr sra srar macrr macri macrd macid machrr ' +
    'machri machrd machid multrr multri neg log2 exp2 cpy_cc cpy_cm cpy_cs cpy_mc cpy_sc cpy_cmx rdacc64u ' +
    'rdacc64l ldacc64u ldacc64l rddel wrdel rddelx wrdelx rddirx wrdirx sat64 wrdld inv or ori and andi xor xori ' +
    'jgez jneg jnz jz jzc jmp apa apb apra aprb aprra aprrb apma apmb chr pitch set interp'
  ).split(' '),
);
/** Instructions whose immediate is an S.15 fraction (IS p.15, p.18, p.19, p.21). */
const S15_IMM = new Set(['addsi', 'multri', 'macri', 'machri']);

function checkLines(lines: IRLine[]): void {
  for (const l of lines) {
    if (!('op' in l)) continue;
    expect(IS_V12.has(l.op), `${l.op} is not in IS v1.2`).toBe(true);
    for (const a of l.args) {
      if (!('imm' in a)) continue;
      expect(Number.isFinite(a.imm)).toBe(true);
      if (S15_IMM.has(l.op)) {
        expect(a.imm, `${l.op} immediate`).toBeGreaterThanOrEqual(-1);
        expect(a.imm, `${l.op} immediate`).toBeLessThanOrEqual(S15_MAX);
      }
      if (['sl', 'sls', 'sr', 'sra'].includes(l.op)) {
        expect(Number.isInteger(a.imm) && a.imm >= 0 && a.imm <= 31, `${l.op} Imm5`).toBe(true);
      }
      if (l.op === 'wrdld') expect(Number.isInteger(a.imm) && a.imm >= 0 && a.imm < 65536).toBe(true);
      if (['andi', 'ori', 'xori'].includes(l.op)) expect(Number.isInteger(a.imm) && a.imm < 65536).toBe(true);
    }
  }
}

describe('every block, every variant: IS v1.2 mnemonics and immediate ranges', () => {
  for (const def of BLOCKS.values()) {
    const bindable = def.params.filter((p) => p.bindable).map((p) => p.id);
    it(`${def.type} with defaults`, () => {
      const r = run(def);
      checkLines(r.lines);
      expect(r).toMatchSnapshot();
    });
    if (bindable.length > 0) {
      it(`${def.type} with every bindable param bound`, () => {
        const r = run(def, {}, bindable);
        checkLines(r.lines);
        expect(r).toMatchSnapshot();
      });
    }
    it(`${def.type} at the extremes of every number param`, () => {
      for (const p of def.params) {
        if (p.kind !== 'number') continue;
        for (const v of [p.min!, p.max!]) checkLines(run(def, { [p.id]: v }).lines);
      }
      for (const fs of [24000, 32000, 44100, 48000]) checkLines(run(def, {}, [], fs).lines);
    });
  }
});

describe('specific codegen', () => {
  it('io blocks copy SFRs', () => {
    expect(runCodegen(ioInput)).toContainEqual({
      op: 'cpy_cs',
      args: [{ sym: 'n::out.l' }, { phys: 'IN0' }],
    });
    expect(runCodegen(ioOutput)).toContainEqual({
      op: 'cpy_sc',
      args: [{ phys: 'OUT1' }, { sym: 'n::in.r' }],
    });
  });

  it('util.gain: 0 dB is a copy, cut is MULTRI, boost is MULTRI + saturating SLS', () => {
    expect(ops(runCodegen(utilGain, { amount: 0 }))).toEqual(['cpy_cc']);
    expect(ops(runCodegen(utilGain, { amount: -6 }))).toEqual(['multri', 'cpy_cc']);
    const boost = runCodegen(utilGain, { amount: 12 });
    expect(ops(boost)).toEqual(['multri', 'sls', 'cpy_cc']);
    // +12 dB = 3.98x = 4 x 0.995
    expect(boost).toContainEqual({ op: 'sls', args: [{ phys: 'ACC32' }, { imm: 2 }] });
    // Controlled: a dB level (dB / 60) turned into a gain with EXP2, 2 doublings of headroom for +12 dB.
    const bound = runCodegen(utilGain, {}, ['amount']);
    expect(ops(bound)).toEqual(['multri', 'addsi', 'exp2', 'multrr', 'sls', 'cpy_cc']);
    expect(bound).toContainEqual({ op: 'sls', args: [{ phys: 'ACC32' }, { imm: 2 }] });
  });

  it('util.gain: a controlled Amount covers -60..+12 dB (a dB level, not a ratio capped at 0 dB)', () => {
    const p = utilGain.params[0]!;
    expect(isDbLevel('util.gain', p)).toBe(true);
    expect(boundRange('util.gain', p)).toEqual({ min: -60, max: 12 });
    expect(normalizeBound('util.gain', p, -60)).toBe(-1);
    expect(normalizeBound('util.gain', p, 12)).toBeCloseTo(0.2, 12);
    expect(normalizeBound('util.gain', p, 0)).toBe(0);
  });

  it('control.pot: identity reads the pot straight into the output; Pot 1..6 is POT0..POT5', () => {
    expect(runCodegen(controlPot)).toContainEqual({
      op: 'cpy_cs',
      args: [{ sym: 'n::out.out' }, { phys: 'POT0_SMTH' }],
    });
    expect(ops(runCodegen(controlPot, { index: 6, smooth: false }))).toEqual(['cpy_cs']);
    expect(runCodegen(controlPot, { index: 6, smooth: false })[1]).toEqual({
      op: 'cpy_cs',
      args: [{ sym: 'n::out.out' }, { phys: 'POT5' }],
    });
  });

  it.each(['linear', 'log', 'antilog'])('control.pot %s taper, inverted, range 0.1-0.9', (taper) => {
    const lines = runCodegen(controlPot, { taper, min: 0.1, max: 0.9, invert: true });
    checkLines(lines);
    expect(lines).toMatchSnapshot();
  });

  it('control.pot log taper over the full range writes its output (regression: it used to write nothing)', () => {
    const lines = runCodegen(controlPot, { taper: 'log' });
    expect(ops(lines)).toEqual(['cpy_cs', 'multrr', 'cpy_cc']);
    expect(lines).toContainEqual({ op: 'cpy_cc', args: [{ sym: 'n::out.out' }, { phys: 'ACC32' }] });
  });

  it('control.pot invert of the full range never needs +1.0', () => {
    const lines = runCodegen(controlPot, { invert: true });
    expect(ops(lines)).toEqual(['cpy_cs', 'multri', 'addsi', 'cpy_cc']);
    expect(lines).toContainEqual({ op: 'multri', args: [{ phys: 'ACC32' }, { imm: -1 }] });
  });

  it('time.delay: fixed time uses WRDLD + INTERP and sizes the line', () => {
    const r = run(timeDelay, { time: 100, feedback: 0 });
    expect(ops(r.lines)).toEqual(['wrdld', 'interp', 'cpy_cc', 'wrdel']);
    expect(r.lines).toContainEqual({ op: 'wrdld', args: [{ phys: 'ACC32' }, { imm: 4800 }] });
    expect(r.resources).toEqual([{ sym: 'n::line', cls: 'delay', size: 4802, lifetime: 'persistent' }]);
    expect(timeDelay.breaksCycles).toBe(true);
  });

  it('time.delay: controlled time reserves 600 ms and scales into bits 30:16', () => {
    const r = run(timeDelay, {}, ['time']);
    expect(r.resources[0]!.size).toBe(28802);
    expect(r.lines).toContainEqual({
      op: 'multri',
      // Half an S.15 step up: the assembler truncates (ADR-012), so this encodes as exactly 28800 steps.
      args: [{ sym: 'n::param.time' }, { imm: 28800.5 / 32768 }],
    });
  });

  it('mod.tremolo: constant rate is a header preset of LFOn_F (DS_V1 p.13)', () => {
    const r = run(modTremolo, { rate: 5 });
    expect(r.presets).toEqual([{ sym: 'n::lfo.F', value: (2 * Math.PI * 5) / 48000, format: 'S.31' }]);
    expect(r.resources).toEqual([{ sym: 'n::lfo', cls: 'sineLfo', lifetime: 'persistent' }]);
    const bound = run(modTremolo, {}, ['rate']);
    expect(bound.presets).toEqual([]);
    expect(bound.lines).toContainEqual({ op: 'cpy_sc', args: [{ sym: 'n::lfo.F' }, { phys: 'ACC32' }] });
  });

  it('mod.chorus: CHR with depth in R15[30:16]', () => {
    const r = run(modChorus, { depth: 5 });
    expect(r.lines).toContainEqual({ op: 'wrdld', args: [{ phys: 'R15' }, { imm: 240 }] });
    expect(r.lines).toContainEqual({ op: 'chr', args: [{ sym: 'n::lfo' }, { sym: 'n::line' }] });
    expect(r.resources).toContainEqual({ sym: 'n::line', cls: 'delay', size: 242, lifetime: 'persistent' });
  });

  it('util.mixer: 0% and 100% are copies', () => {
    expect(runCodegen(utilMixer, { mix: 0 })).toContainEqual({
      op: 'cpy_cc',
      args: [{ sym: 'n::out.out' }, { sym: 'n::in.dry' }],
    });
    expect(runCodegen(utilMixer, { mix: 100 })).toContainEqual({
      op: 'cpy_cc',
      args: [{ sym: 'n::out.out' }, { sym: 'n::in.wet' }],
    });
    expect(ops(runCodegen(utilMixer, { mix: 30 }))).toEqual(['subs', 'multri', 'adds', 'cpy_cc']);
  });

  it('dyn.drive: soft clip keeps immediates in S.15', () => {
    // Drive 0 dB still scales by 1 / 1.5, the clip's small-signal slope (ADR-030).
    expect(ops(runCodegen(dynDrive, { drive: 0, level: 0 }))).toEqual([
      'multri',
      'cpy_cc',
      'multrr',
      'multri',
      'addsi',
      'multrr',
      'sls',
      'cpy_cc',
    ]);
  });

  it('control.switch: momentary and toggle (toggle state preset to 0)', () => {
    expect(ops(runCodegen(controlSwitch, { index: 3 }))).toEqual(['cpy_cs', 'andi', 'sls', 'cpy_cc']);
    const t = run(controlSwitch, { index: 2, mode: 'toggle' }); // switch 2 = SW1
    expect(ops(t.lines)).toEqual(['cpy_cs', 'andi', 'sl', 'sra', 'xor', 'cpy_cc', 'sr', 'cpy_cc']);
    expect(t.lines).toContainEqual({ op: 'andi', args: [{ phys: 'ACC32' }, { imm: 0x0800 }] });
    expect(t.presets).toEqual([{ sym: 'n::state', value: 0, format: 'S.31' }]);
  });

  it('control.tap: TAPTEMPO scaled to the range', () => {
    const lines = runCodegen(controlTap, { range: 600 });
    expect(lines).toContainEqual({ op: 'cpy_cs', args: [{ phys: 'ACC32' }, { phys: 'TAPTEMPO' }] });
    expect(ops(lines)).toEqual(['cpy_cs', 'sls', 'multri', 'sls', 'cpy_cc']);
  });

  it('filter.onepole: coefficient from IS p.45 formula', () => {
    const lines = runCodegen(filterOnepole, { freq: 1000 });
    expect(lines).toContainEqual({
      op: 'multri',
      args: [{ phys: 'ACC32' }, { imm: 1 - Math.exp((-2 * Math.PI * 1000) / 48000) }],
    });
    expect(ops(runCodegen(filterOnepole, { mode: 'highpass' }))).toEqual([
      'subs',
      'multri',
      'adds',
      'cpy_cc',
      'subs',
      'cpy_cc',
    ]);
  });

  it('stateful blocks break cycles, the rest do not', () => {
    const breakers = [...BLOCKS.values()].filter((d) => d.breaksCycles).map((d) => d.type);
    expect(breakers).toEqual([
      'dyn.asym',
      'dyn.chainsaw',
      'dyn.compressor',
      'dyn.envelope',
      'dyn.gate',
      'dyn.metal',
      'filter.dcblock',
      'filter.onepole',
      'filter.shelf',
      'filter.svf',
      'filter.tilt',
      'mod.chorus',
      'mod.flanger',
      'mod.phaser',
      'mod.vibrato',
      'time.allpass',
      'time.comb',
      'time.delay',
      'time.multitap',
      'time.pingpong',
      'time.reverb',
    ]);
  });

  it('BLOCKS is keyed by type and sorted', () => {
    const keys = [...BLOCKS.keys()];
    expect(keys).toEqual([...keys].sort());
    for (const [k, d] of BLOCKS) expect(d.type).toBe(k);
    expect(keys).toHaveLength(34);
  });

  it('every block codegen is deterministic', () => {
    for (const def of BLOCKS.values()) expect(run(def)).toEqual(run(def));
  });
});
