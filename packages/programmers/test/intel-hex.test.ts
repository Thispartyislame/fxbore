import { describe, expect, it } from 'vitest';
import { validateIntelHex } from '../src/index.ts';
import { EOF, GOOD_HEX, record } from './hex-fixtures.ts';

function codes(text: string): { detail?: string; line?: number }[] {
  const r = validateIntelHex(text);
  if (r.ok) throw new Error('expected failure');
  expect(r.diagnostics.every((d) => d.code === 'HEX_MALFORMED' && d.severity === 'error')).toBe(true);
  return r.diagnostics;
}

describe('validateIntelHex', () => {
  it('accepts a well-formed file with CRLF and counts data bytes', () => {
    const r = validateIntelHex(GOOD_HEX);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.dataBytes).toBe(8);
      expect(r.records.map((x) => x.type)).toEqual([0, 0, 1]);
      expect(r.records[1]!.address).toBe(4);
      expect([...r.records[1]!.data]).toEqual([5, 6, 7, 8]);
    }
  });

  it('accepts lower-case hex digits, LF endings and extended address records', () => {
    const text = [record(4, 0, [0x00, 0x01]), record(0, 0x10, [0xab]).toLowerCase(), EOF].join('\n');
    expect(validateIntelHex(text).ok).toBe(true);
  });

  it('rejects an empty file', () => {
    expect(codes('')[0]!.detail).toMatch(/empty/);
    expect(codes('\n\n')[0]!.detail).toMatch(/empty/);
  });

  it('rejects a bad checksum with its line number', () => {
    const bad = record(0, 0, [1, 2]).slice(0, -2) + '00';
    const d = codes([record(0, 0, [9]), bad, EOF].join('\n'));
    expect(d[0]!.line).toBe(2);
    expect(d[0]!.detail).toMatch(/Checksum/);
  });

  it('rejects a missing colon, odd digits, non-hex and short records', () => {
    expect(codes(`00000001FF`)[0]!.detail).toMatch(/':'/);
    expect(codes(`:00000001F`)[0]!.detail).toMatch(/odd|non-hex/);
    expect(codes(`:0000000ZFF`)[0]!.detail).toMatch(/non-hex/);
    expect(codes(`:000001`)[0]!.detail).toMatch(/too short/);
  });

  it('rejects a length byte that does not match the payload', () => {
    const r = record(0, 0, [1, 2, 3]);
    const lying = ':02' + r.slice(3);
    expect(codes(`${lying}\n${EOF}`)[0]!.detail).toMatch(/Length byte/);
  });

  it('rejects unknown record types and wrong fixed lengths', () => {
    expect(codes(`${record(6, 0, [])}\n${EOF}`)[0]!.detail).toMatch(/Unknown record type/);
    expect(codes(`${record(4, 0, [1])}\n${EOF}`)[0]!.detail).toMatch(/must carry 2/);
    expect(codes(record(1, 0, [0]))[0]!.detail).toMatch(/must carry 0/);
  });

  it('requires an EOF record, and nothing after it', () => {
    expect(codes(record(0, 0, [1]))[0]!.detail).toMatch(/Missing end-of-file/);
    expect(codes(`${EOF}\n${record(0, 0, [1])}`)[0]!.detail).toMatch(/after the end-of-file/);
  });

  it('has a beginner-friendly message', () => {
    const d = codes('garbage')[0] as { message?: string };
    expect(d.message).toMatch(/damaged/);
  });
});
