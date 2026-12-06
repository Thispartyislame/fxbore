import { describe, expect, it } from 'vitest';
import { CONTRACTS_VERSION } from '@fxstudio/contracts';
import type { IR, ProgramImage } from '@fxstudio/contracts';
import {
  compile,
  createEmulator,
  EmulatorUnavailableError,
  FXCORE_LIMITS,
  ISA_TABLE,
  toolchain,
} from './index.ts';

describe('@fxstudio/fxcore-core public surface', () => {
  it('links to contracts', () => {
    expect(CONTRACTS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('assemble: no image, source diagnostics, then ASM_ENCODER_UNAVAILABLE', () => {
    const ok = toolchain.assemble('cpy_cs r0, in0\ncpy_sc out0, r0');
    expect(ok.image).toBeUndefined();
    expect(ok.listing).toEqual([]);
    expect(ok.diagnostics.map((d) => d.code)).toEqual(['ASM_ENCODER_UNAVAILABLE']);

    const bad = toolchain.assemble('frob r0');
    expect(bad.image).toBeUndefined();
    expect(bad.diagnostics.map((d) => d.code)).toEqual(['ASM_UNKNOWN_MNEMONIC']);
  });

  it('hex/disassembly throw a clear error until the image layout is known', () => {
    const img = {} as ProgramImage;
    expect(() => toolchain.toHex(img)).toThrow(/not available yet/);
    expect(() => toolchain.fromHex('')).toThrow(/not available yet/);
    expect(() => toolchain.disassemble(img)).toThrow(/not available yet/);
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

  it('emulator throws a clear error', () => {
    const emu = createEmulator(48000);
    expect(emu.sampleRate).toBe(48000);
    expect(() => emu.load({} as ProgramImage)).toThrow(EmulatorUnavailableError);
    expect(() => emu.reset()).toThrow(/Instruction Set/);
    expect(() => createEmulator(0)).toThrow(RangeError);
  });

  it('ISA table has no encodings and nothing verified (rule zero)', () => {
    expect(ISA_TABLE.length).toBeGreaterThan(0);
    for (const e of ISA_TABLE) {
      expect(e.encoding).toBeNull();
      expect(e.verified).toBe(false);
    }
  });

  it('limits object matches the contract', () => {
    expect(FXCORE_LIMITS.programSlots.value).toBe(16);
  });
});
