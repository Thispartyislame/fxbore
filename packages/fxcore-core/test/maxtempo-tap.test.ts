/**
 * MAXTEMPO as a header preset (`.sreg MAXTEMPO n`, from compile() via MAXTEMPO_PRESET_SYM) vs the same limit
 * written by code every sample (WRDLD/ORI/CPY_SC, blocks/shared/tap.ts emitMaxTempo): in the emulator both
 * must measure the same tap tempo, with 3 fewer instructions for the preset. Taps further apart than MAXTEMPO
 * samples start over (IS v1.2 p.48). Emulator behaviour only; the chip's counter width is UNVERIFIED.
 */
import type { ControlChange } from '../src/runProgram.ts';
import type { IR, IRLine } from '@fxstudio/contracts';
import { describe, expect, it } from 'vitest';
import { compile, MAXTEMPO_PRESET_SYM } from '../src/compile.ts';
import { DEFAULT_CONTROLS, runProgram } from '../src/runProgram.ts';
import { toolchain } from '../src/toolchain.ts';

const LIMIT = 96000; // 2 s at 48 kHz

function ir(mode: 'default' | 'preset' | 'code'): IR {
  const code: IRLine[] = [];
  if (mode === 'code') {
    code.push(
      { op: 'wrdld', args: [{ phys: 'ACC32' }, { imm: Math.floor(LIMIT / 65536) }] },
      { op: 'ori', args: [{ phys: 'ACC32' }, { imm: LIMIT % 65536 }] },
      { op: 'cpy_sc', args: [{ phys: 'MAXTEMPO' }, { phys: 'ACC32' }] },
    );
  }
  code.push(
    { op: 'cpy_cs', args: [{ sym: 't::x' }, { phys: 'TAPTEMPO' }] },
    { op: 'cpy_sc', args: [{ phys: 'OUT0' }, { sym: 't::x' }] },
  );
  return {
    irVersion: 1,
    name: `tap_${mode}`,
    sampleRate: 48000,
    presets: mode === 'preset' ? [{ sym: MAXTEMPO_PRESET_SYM, value: LIMIT, format: 'int' }] : [],
    instances: [
      {
        nodeId: 't',
        blockType: 'test.tap',
        resources: [{ sym: 't::x', cls: 'coreReg', lifetime: 'sample' }],
        code,
      },
    ],
  };
}

function build(mode: 'default' | 'preset' | 'code') {
  const r = compile(ir(mode));
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const a = toolchain.assemble(r.asm.lines.map((l) => l.text).join('\n') + '\n', { name: `tap_${mode}` });
  if (!a.image) throw new Error(a.diagnostics.map((d) => d.message).join('; '));
  return a.image;
}

/** Tap at each frame in `at` (held 200 samples); TAPTEMPO read at the end. */
function measure(mode: 'default' | 'preset' | 'code', at: number[]): number {
  const changes: ControlChange[] = [];
  const base = DEFAULT_CONTROLS;
  for (const f of at) {
    changes.push(
      { at: f, controls: { ...base, tap: true } },
      { at: f + 200, controls: { ...base, tap: false } },
    );
  }
  const frames = (at.at(-1) ?? 0) + 1000;
  const [out0] = runProgram(build(mode), [], changes, frames);
  return Math.round((out0[frames - 1] ?? 0) * 2 ** 31);
}

describe('MAXTEMPO header preset vs code', () => {
  it('the preset costs 3 fewer instructions than the code', () => {
    expect(build('code').instructions.length - build('preset').instructions.length).toBe(3);
  });

  it('measures the same tap tempo as the code', () => {
    for (const gap of [24000, 60000, 95000]) {
      const p = measure('preset', [1000, 1000 + gap]);
      expect(p, `gap ${gap}`).toBe(measure('code', [1000, 1000 + gap]));
      expect(p, `gap ${gap}`).toBe(gap);
    }
    // Past the limit the second tap starts over: no tempo yet.
    expect(measure('preset', [1000, 1000 + LIMIT + 2000])).toBe(measure('code', [1000, 1000 + LIMIT + 2000]));
    expect(measure('preset', [1000, 1000 + LIMIT + 2000])).toBe(0);
    // Without either, the header default (32767) refuses the 60000-sample gap.
    expect(measure('default', [1000, 61000])).toBe(0);
  });
});

describe('MAXTEMPO preset checks', () => {
  const codes = (presets: IR['presets']) =>
    compile({ ...ir('default'), presets })
      .diagnostics.filter((d) => d.severity === 'error')
      .map((d) => d.code);

  it('accepts whole sample counts 1..2^31-1, any case of the name', () => {
    expect(codes([{ sym: 'maxtempo', value: 2 ** 31 - 1, format: 'int' }])).toEqual([]);
    const r = compile({ ...ir('default'), presets: [{ sym: 'MAXTEMPO', value: 1, format: 'int' }] });
    expect(r.asm.lines.map((l) => l.text)).toContain('.sreg MAXTEMPO 1');
  });

  it('refuses other values, formats and two different values', () => {
    expect(codes([{ sym: MAXTEMPO_PRESET_SYM, value: 0, format: 'int' }])).toEqual(['PRESET_RANGE']);
    expect(codes([{ sym: MAXTEMPO_PRESET_SYM, value: 2 ** 31, format: 'int' }])).toEqual(['PRESET_RANGE']);
    expect(codes([{ sym: MAXTEMPO_PRESET_SYM, value: 1.5, format: 'int' }])).toEqual(['PRESET_RANGE']);
    expect(codes([{ sym: MAXTEMPO_PRESET_SYM, value: 0.5, format: 'S.31' }])).toEqual(['PRESET_RANGE']);
    expect(
      codes([
        { sym: MAXTEMPO_PRESET_SYM, value: 1000, format: 'int' },
        { sym: MAXTEMPO_PRESET_SYM, value: 2000, format: 'int' },
      ]),
    ).toEqual(['PRESET_DUPLICATE']);
    expect(
      codes([
        { sym: MAXTEMPO_PRESET_SYM, value: 1000, format: 'int' },
        { sym: MAXTEMPO_PRESET_SYM, value: 1000, format: 'int' },
      ]),
    ).toEqual([]);
  });

  it('the assembler refuses a decimal preset above 2^31-1 but takes the same bits in hex', () => {
    for (const d of [
      '.creg r0 2147483648',
      '.mreg mr0 4294967295',
      '.equ big 2147483648\n.sreg maxtempo big',
    ])
      expect(toolchain.assemble(`${d}\ncpy_cc r0, r0\n`).image, d).toBeUndefined();
    for (const d of ['.creg r0 0x80000000', '.sreg maxtempo 0xFFFFFFFF', '.creg r0 -2147483648'])
      expect(toolchain.assemble(`${d}\ncpy_cc r0, r0\n`).image, d).toBeDefined();
  });
});
