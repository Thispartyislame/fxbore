import { describe, expect, it } from 'vitest';
import { CONTRACTS_VERSION } from '@fxstudio/contracts';
import type { IR, ProgramImage } from '@fxstudio/contracts';
import { compile, createEmulator, FXCORE_LIMITS, ISA_TABLE, toolchain } from './index.ts';

const SRC =
  'cpy_cs r0, in0\nmultri r0, 0.5\ncpy_sc out0, acc32\n.creg r1 0x1234\n.mreg mr2 0.5\n.sreg pot0_k 12';

describe('@fxstudio/fxcore-core public surface', () => {
  it('links to contracts', () => {
    expect(CONTRACTS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('assemble produces words, listing, presets, sections and a digest', () => {
    const r = toolchain.assemble(SRC, { name: 'demo' });
    expect(r.diagnostics).toEqual([]);
    const img = r.image as ProgramImage;
    expect(Array.from(img.instructions, (w) => w.toString(16))).toEqual(['64000000', '32003fff', '68100004']);
    expect(r.listing.map((l) => [l.line, l.pc])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
    expect(img.presets).toEqual([
      { target: 'r1', raw: 0x1234 },
      { target: 'mr2', raw: 0x3fffffff },
      { target: 'pot0_k', raw: 12 },
    ]);
    expect(img.sections.map((s) => [s.id, s.bytes.length])).toEqual([
      ['mreg', 514],
      ['creg', 66],
      ['sfr', 50],
      ['program', 14],
    ]);
    expect(img.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(toolchain.assemble(SRC, { name: 'demo' }).image?.digest).toBe(img.digest);
  });

  it('toHex / fromHex round-trip', () => {
    const img = toolchain.assemble(SRC).image as ProgramImage;
    const hex = toolchain.toHex(img);
    expect(hex.endsWith(':00000001FF\n')).toBe(true);
    const back = toolchain.fromHex(hex);
    expect(back.instructions).toEqual(img.instructions);
    expect(back.digest).toBe(img.digest);
    expect(toolchain.toHex(back)).toBe(hex);
  });

  it('disassemble gives source that assembles to the same words', () => {
    const img = toolchain.assemble(SRC).image as ProgramImage;
    const again = toolchain.assemble(toolchain.disassemble(img)).image as ProgramImage;
    expect(again.instructions).toEqual(img.instructions);
  });

  it('assemble stops at source errors and gives no image', () => {
    const bad = toolchain.assemble('frob r0');
    expect(bad.image).toBeUndefined();
    expect(bad.diagnostics.map((d) => d.code)).toEqual(['ASM_UNKNOWN_MNEMONIC']);
  });

  it('compile stub reports availability from the chip limits', () => {
    const ir: IR = { irVersion: 1, name: 'x', sampleRate: 48000, instances: [], presets: [] };
    const r = compile(ir);
    expect(r.asm).toEqual({ name: 'x', lines: [] });
    expect(r.report.available).toMatchObject({
      instructions: 1024,
      insclks: 3500,
      delayWords: 32768,
      mregs: 128,
    });
    expect(r.diagnostics[0]?.code).toBe('COMPILE_UNAVAILABLE');
  });

  it('emulator factory validates the sample rate', () => {
    expect(createEmulator(48000).sampleRate).toBe(48000);
    expect(() => createEmulator(0)).toThrow(RangeError);
  });

  it('every ISA entry has a verified encoding and no clock cost', () => {
    expect(ISA_TABLE).toHaveLength(72);
    for (const e of ISA_TABLE) {
      expect(e.encoding).not.toBeNull();
      expect(e.verified).toBe(true);
      expect(e.cycles).toBeNull();
    }
    expect(FXCORE_LIMITS.programSlots.value).toBe(16);
  });
});
