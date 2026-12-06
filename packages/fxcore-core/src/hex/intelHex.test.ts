import { describe, expect, it } from 'vitest';
import {
  IntelHexError,
  parseIntelHex,
  parseIntelHexSegments,
  RecordType,
  recordChecksum,
  segmentsToRecords,
  serializeRecords,
  serializeSegments,
} from './intelHex.ts';

// Classic textbook record: 16 bytes at 0x0100.
const TEXTBOOK = ':10010000214601360121470136007EFE09D2190140\r\n:00000001FF\r\n';

describe('Intel HEX', () => {
  it('parses a standard data record and EOF', () => {
    const recs = parseIntelHex(TEXTBOOK);
    expect(recs).toHaveLength(2);
    expect(recs[0]?.type).toBe(RecordType.Data);
    expect(recs[0]?.address).toBe(0x0100);
    expect(Array.from(recs[0]?.data ?? []).slice(0, 4)).toEqual([0x21, 0x46, 0x01, 0x36]);
    expect(recs[1]?.type).toBe(RecordType.EndOfFile);
  });

  it('computes checksums', () => {
    const recs = parseIntelHex(TEXTBOOK);
    expect(recordChecksum(recs[0]!)).toBe(0x40);
    expect(recordChecksum(recs[1]!)).toBe(0xff);
  });

  it('round-trips text exactly (CRLF, upper case)', () => {
    expect(serializeRecords(parseIntelHex(TEXTBOOK))).toBe(TEXTBOOK);
  });

  it('supports LF and lower-case output and parses either', () => {
    const lf = serializeRecords(parseIntelHex(TEXTBOOK), { eol: '\n', upperCase: false });
    expect(lf).toBe(TEXTBOOK.toLowerCase().replace(/\r\n/g, '\n'));
    expect(parseIntelHex(lf)).toEqual(parseIntelHex(TEXTBOOK));
  });

  it('round-trips segments across a 64 KiB boundary with type-04 records', () => {
    const bytes = new Uint8Array(40).map((_, i) => (i * 7) & 0xff);
    const segs = [
      { address: 0xfff0, bytes },
      { address: 0x20000, bytes: new Uint8Array([1, 2, 3]) },
    ];
    const recs = segmentsToRecords(segs);
    expect(recs.map((r) => r.type)).toEqual([0, 4, 0, 0, 4, 0, 1]);
    expect(recs[0]?.data.length).toBe(16); // stops at the boundary
    const text = serializeSegments(segs);
    expect(parseIntelHexSegments(text)).toEqual(segs);
  });

  it('merges adjacent data and rejects overlaps', () => {
    const t = serializeRecords([
      { type: RecordType.Data, address: 0, data: new Uint8Array([1, 2]) },
      { type: RecordType.Data, address: 2, data: new Uint8Array([3]) },
      { type: RecordType.EndOfFile, address: 0, data: new Uint8Array() },
    ]);
    expect(parseIntelHexSegments(t)).toEqual([{ address: 0, bytes: new Uint8Array([1, 2, 3]) }]);
    const bad = serializeRecords([
      { type: RecordType.Data, address: 0, data: new Uint8Array([1, 2]) },
      { type: RecordType.Data, address: 1, data: new Uint8Array([3]) },
      { type: RecordType.EndOfFile, address: 0, data: new Uint8Array() },
    ]);
    expect(() => parseIntelHexSegments(bad)).toThrow(/overlapping/);
  });

  it('honours extended segment address (type 02)', () => {
    const t = serializeRecords([
      { type: RecordType.ExtendedSegmentAddress, address: 0, data: new Uint8Array([0x10, 0x00]) },
      { type: RecordType.Data, address: 4, data: new Uint8Array([9]) },
      { type: RecordType.EndOfFile, address: 0, data: new Uint8Array() },
    ]);
    expect(parseIntelHexSegments(t)).toEqual([{ address: 0x10004, bytes: new Uint8Array([9]) }]);
  });

  it.each([
    [':10010000214601360121470136007EFE09D2190141\n:00000001FF', /checksum/],
    ['10010000\n:00000001FF', /":"/],
    [':0100000001\n:00000001FF', /byte count/],
    [':0101\n:00000001FF', /too short/],
    [':000000060FA\n', /even number/],
    [':00000006FA\n', /unknown record type/],
    [':0100000001FE\n', /end-of-file/],
    [':00000001FF\n:00000001FF', /after end-of-file/],
    [':0100000100FE\n', /must carry 0/],
  ])('rejects %j', (text, msg) => {
    expect(() => parseIntelHex(text)).toThrow(IntelHexError);
    expect(() => parseIntelHex(text)).toThrow(msg);
  });

  it('reports the failing line number', () => {
    try {
      parseIntelHex(':00000001FF\n\n:00000001FF');
      expect.fail('should throw');
    } catch (e) {
      expect((e as IntelHexError).line).toBe(3);
    }
  });
});
