import { describe, expect, it } from 'vitest';
import {
  CORE_REGISTERS,
  FIXED_FORMATS,
  lfoFrequencyCoefficient,
  pitchShiftCoefficient,
  rampFrequencyCoefficient,
  REGISTER_BITS,
  SFR_BY_NAME,
  SFRS,
} from './datasheet.ts';
import { FXCORE_LIMITS } from './limits.ts';

describe('datasheet facts (DS_V1)', () => {
  it('core register encodings: R0-R15 = 0-15, ACC32 = 16, FLAGS = 17', () => {
    expect(CORE_REGISTERS.map((r) => [r.name, r.encoding])).toEqual([
      ...Array.from({ length: 16 }, (_, i) => [`R${i}`, i]),
      ['ACC32', 16],
      ['FLAGS', 17],
    ]);
  });

  it('SFR numbers are unique and cover 0..48', () => {
    const nums = SFRS.map((s) => s.number).filter((n): n is number => n !== null);
    expect(new Set(nums).size).toBe(nums.length);
    expect([...nums].sort((a, b) => a - b)).toEqual(Array.from({ length: 49 }, (_, i) => i));
    expect(SFR_BY_NAME.get('pot3_smth')?.number).toBe(25);
    expect(SFR_BY_NAME.get('lfo2_c')?.number).toBe(39);
    expect(SFR_BY_NAME.get('taptempo')?.number).toBe(45);
    expect(SFR_BY_NAME.get('swdbrld')).toMatchObject({ number: null, sregOnly: true });
  });

  it('every fact carries a DS_V1 page', () => {
    for (const x of [...CORE_REGISTERS, ...SFRS, ...REGISTER_BITS, ...FIXED_FORMATS]) {
      expect(x.source).toMatch(/^(DS_V1|IS v1\.2) p\.\d/);
      expect(x.verified).toBe(true);
    }
  });

  it('bit fields do not overlap within a register', () => {
    for (const r of REGISTER_BITS) {
      const bits = r.fields.flatMap((f) => Array.from({ length: f.width ?? 1 }, (_, i) => f.bit + i));
      expect(new Set(bits).size, r.register).toBe(bits.length);
    }
  });

  it('coefficient formulas', () => {
    expect(lfoFrequencyCoefficient(1, 48000)).toBeCloseTo(((2 ** 31 - 1) * 2 * Math.PI) / 48000, 6);
    expect(rampFrequencyCoefficient(1, 32768)).toBe(2 ** 17);
    // +1 octave with a 4096-word line: -2^20 (matches the official double-shift example).
    expect(pitchShiftCoefficient(1, 4096)).toBe(-1048576);
    expect(pitchShiftCoefficient(-1, 512)).toBe(2 ** 22);
  });
});

describe('FXCORE_LIMITS', () => {
  it('datasheet limits are verified', () => {
    expect(FXCORE_LIMITS.instructions).toMatchObject({ value: 1024, verified: true });
    expect(FXCORE_LIMITS.delayMemoryWords).toMatchObject({ value: 32768, verified: true });
    expect(FXCORE_LIMITS.coreRegisters.value).toBe(16);
    expect(FXCORE_LIMITS.mregs.value).toBe(128);
    expect(FXCORE_LIMITS.sineLfos.value).toBe(4);
    expect(FXCORE_LIMITS.rampLfos.value).toBe(2);
    expect(FXCORE_LIMITS.pots.value).toBe(6);
    expect(FXCORE_LIMITS.switches.value).toBe(5);
    expect(FXCORE_LIMITS.userOutputs.value).toBe(2);
    expect(FXCORE_LIMITS.programSlots.value).toBe(16);
  });

  it('insclksPerSample scales from the 48 kHz point and is unverified', () => {
    expect(FXCORE_LIMITS.insclksPerSample(48000)).toMatchObject({ value: 3500, verified: false });
    expect(FXCORE_LIMITS.insclksPerSample(32000).value).toBe(5250);
    expect(FXCORE_LIMITS.insclksPerSample(44100).value).toBe(3810);
    expect(() => FXCORE_LIMITS.insclksPerSample(0)).toThrow(RangeError);
  });
});
