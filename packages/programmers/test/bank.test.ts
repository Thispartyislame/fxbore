import { describe, expect, it } from 'vitest';
import type { Slot } from '@fxstudio/contracts';
import { ProgrammerError, bankFileMap, type BankEntry } from '../src/index.ts';
import { goodHexWith } from './hex-fixtures.ts';

function codesOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProgrammerError);
    return (e as ProgrammerError).diagnostics.map((d) => d.code);
  }
  throw new Error('expected throw');
}

describe('bankFileMap', () => {
  it('maps a full bank to 0.hex .. F.hex in slot order', () => {
    const entries: BankEntry[] = Array.from({ length: 16 }, (_, i) => ({
      slot: (15 - i) as Slot,
      hexText: goodHexWith(15 - i),
    }));
    const map = bankFileMap(entries);
    expect(Object.keys(map)).toEqual([...'0123456789ABCDEF'].map((c) => `${c}.hex`));
    expect(map['C.hex']).toBe(goodHexWith(12));
  });

  it('handles a sparse bank and an empty bank', () => {
    expect(Object.keys(bankFileMap([{ slot: 3, hexText: goodHexWith(3) }]))).toEqual(['3.hex']);
    expect(bankFileMap([])).toEqual({});
  });

  it('rejects duplicate slots, bad slots and malformed hex, all at once', () => {
    const codes = codesOf(() =>
      bankFileMap([
        { slot: 1, hexText: goodHexWith(1) },
        { slot: 1, hexText: goodHexWith(2) },
        { slot: 16 as Slot, hexText: goodHexWith(3) },
        { slot: 2, hexText: 'junk' },
      ]),
    );
    expect(codes).toEqual(['BANK_DUPLICATE_SLOT', 'PROG_BAD_SLOT', 'HEX_MALFORMED']);
  });

  it('rejects more than 16 entries', () => {
    const entries = Array.from({ length: 17 }, (_, i) => ({
      slot: (i % 16) as Slot,
      hexText: goodHexWith(i),
    }));
    expect(codesOf(() => bankFileMap(entries))).toContain('BANK_TOO_MANY');
  });
});
