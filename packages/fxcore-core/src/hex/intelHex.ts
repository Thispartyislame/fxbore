/**
 * Generic Intel HEX reader/writer (public Intel HEX format, record types 00-05).
 *
 * This module knows nothing about how FXCore programs are laid out inside a .hex file;
 * that layout (sections, addresses, record length, line endings used by FXCore Asm) is
 * UNVERIFIED and will be defined separately from the official documents.
 */

export const RecordType = {
  Data: 0x00,
  EndOfFile: 0x01,
  ExtendedSegmentAddress: 0x02,
  StartSegmentAddress: 0x03,
  ExtendedLinearAddress: 0x04,
  StartLinearAddress: 0x05,
} as const;
export type RecordType = (typeof RecordType)[keyof typeof RecordType];

export interface HexRecord {
  type: RecordType;
  /** 16-bit address field. */
  address: number;
  data: Uint8Array;
}

export interface HexSegment {
  /** Absolute byte address (after extended-address records are applied). */
  address: number;
  bytes: Uint8Array;
}

export class IntelHexError extends Error {
  constructor(
    message: string,
    /** 1-based line in the hex text. */
    readonly line: number,
  ) {
    super(`Intel HEX line ${line}: ${message}`);
    this.name = 'IntelHexError';
  }
}

const hex2 = (n: number): string => n.toString(16).toUpperCase().padStart(2, '0');

export function recordChecksum(rec: HexRecord): number {
  let sum = rec.data.length + ((rec.address >> 8) & 0xff) + (rec.address & 0xff) + rec.type;
  for (const b of rec.data) sum += b;
  return (0x100 - (sum & 0xff)) & 0xff;
}

/** Parse Intel HEX text into records. Blank lines are ignored. Throws IntelHexError. */
export function parseIntelHex(text: string): HexRecord[] {
  const records: HexRecord[] = [];
  const lines = text.split(/\r?\n/);
  let sawEof = false;
  for (let ln = 0; ln < lines.length; ln++) {
    const lineNo = ln + 1;
    const line = (lines[ln] ?? '').trim();
    if (line === '') continue;
    if (sawEof) throw new IntelHexError('data after end-of-file record', lineNo);
    if (line[0] !== ':') throw new IntelHexError('record does not start with ":"', lineNo);
    const body = line.slice(1);
    if (body.length % 2 !== 0 || !/^[0-9A-Fa-f]*$/.test(body)) {
      throw new IntelHexError('record is not an even number of hex digits', lineNo);
    }
    const bytes = new Uint8Array(body.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
    if (bytes.length < 5) throw new IntelHexError('record is too short', lineNo);
    const len = bytes[0] as number;
    if (bytes.length !== len + 5) {
      throw new IntelHexError(`byte count says ${len} data bytes but record has ${bytes.length - 5}`, lineNo);
    }
    let sum = 0;
    for (const b of bytes) sum += b;
    if ((sum & 0xff) !== 0) {
      throw new IntelHexError(`checksum mismatch (expected ${hex2(recordChecksumOf(bytes))})`, lineNo);
    }
    const type = bytes[3] as number;
    if (type > 5) throw new IntelHexError(`unknown record type ${hex2(type)}`, lineNo);
    const rec: HexRecord = {
      type: type as RecordType,
      address: ((bytes[1] as number) << 8) | (bytes[2] as number),
      data: bytes.slice(4, 4 + len),
    };
    validateRecordShape(rec, lineNo);
    if (type === RecordType.EndOfFile) sawEof = true;
    records.push(rec);
  }
  if (!sawEof) throw new IntelHexError('missing end-of-file record', lines.length);
  return records;
}

function recordChecksumOf(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length - 1; i++) sum += bytes[i] as number;
  return (0x100 - (sum & 0xff)) & 0xff;
}

function validateRecordShape(rec: HexRecord, line: number): void {
  const want: Partial<Record<RecordType, number>> = {
    [RecordType.EndOfFile]: 0,
    [RecordType.ExtendedSegmentAddress]: 2,
    [RecordType.StartSegmentAddress]: 4,
    [RecordType.ExtendedLinearAddress]: 2,
    [RecordType.StartLinearAddress]: 4,
  };
  const n = want[rec.type];
  if (n !== undefined && rec.data.length !== n) {
    throw new IntelHexError(`record type ${hex2(rec.type)} must carry ${n} data bytes`, line);
  }
}

export interface SerializeOptions {
  /** Line ending. Default "\r\n" (UNVERIFIED which one FXCore Asm writes). */
  eol?: string;
  /** Emit a trailing line ending after the EOF record. Default true. */
  trailingEol?: boolean;
  /** Upper-case hex digits. Default true. */
  upperCase?: boolean;
}

/** Serialise records exactly as given (checksums computed). */
export function serializeRecords(records: readonly HexRecord[], opts: SerializeOptions = {}): string {
  const eol = opts.eol ?? '\r\n';
  const lines = records.map((r) => {
    if (r.data.length > 255) throw new Error('Intel HEX record data longer than 255 bytes');
    let s = ':' + hex2(r.data.length) + hex2((r.address >> 8) & 0xff) + hex2(r.address & 0xff) + hex2(r.type);
    for (const b of r.data) s += hex2(b);
    s += hex2(recordChecksum(r));
    return opts.upperCase === false ? s.toLowerCase() : s;
  });
  return lines.join(eol) + (opts.trailingEol === false ? '' : eol);
}

export interface BuildOptions {
  /** Data bytes per record. Default 16. */
  bytesPerRecord?: number;
}

/**
 * Turn memory segments into records: data records, type-04 records whenever the upper
 * 16 address bits change, then an EOF record. Segments are emitted in the order given.
 */
export function segmentsToRecords(segments: readonly HexSegment[], opts: BuildOptions = {}): HexRecord[] {
  const per = opts.bytesPerRecord ?? 16;
  if (per < 1 || per > 255) throw new Error('bytesPerRecord must be 1..255');
  const out: HexRecord[] = [];
  let upper = 0;
  for (const seg of segments) {
    let off = 0;
    while (off < seg.bytes.length) {
      const addr = seg.address + off;
      if (addr > 0xffffffff) throw new Error('address beyond 32 bits');
      const hi = Math.floor(addr / 0x10000);
      if (hi !== upper) {
        out.push({
          type: RecordType.ExtendedLinearAddress,
          address: 0,
          data: new Uint8Array([(hi >> 8) & 0xff, hi & 0xff]),
        });
        upper = hi;
      }
      const lo = addr & 0xffff;
      // Do not let a record cross a 64 KiB boundary.
      const n = Math.min(per, seg.bytes.length - off, 0x10000 - lo);
      out.push({ type: RecordType.Data, address: lo, data: seg.bytes.slice(off, off + n) });
      off += n;
    }
  }
  out.push({ type: RecordType.EndOfFile, address: 0, data: new Uint8Array(0) });
  return out;
}

/**
 * Apply address records and collect data into contiguous segments, sorted by address.
 * Adjacent data is merged; overlapping data throws.
 */
export function recordsToSegments(records: readonly HexRecord[]): HexSegment[] {
  const chunks: { address: number; bytes: Uint8Array }[] = [];
  let base = 0;
  for (const r of records) {
    if (r.type === RecordType.ExtendedLinearAddress)
      base = (((r.data[0] ?? 0) << 8) | (r.data[1] ?? 0)) * 0x10000;
    else if (r.type === RecordType.ExtendedSegmentAddress)
      base = (((r.data[0] ?? 0) << 8) | (r.data[1] ?? 0)) * 16;
    else if (r.type === RecordType.Data) chunks.push({ address: base + r.address, bytes: r.data });
  }
  chunks.sort((a, b) => a.address - b.address);
  const segs: { address: number; parts: Uint8Array[]; end: number }[] = [];
  for (const c of chunks) {
    const last = segs[segs.length - 1];
    if (last && c.address < last.end)
      throw new Error(`overlapping data at address 0x${c.address.toString(16)}`);
    if (last && c.address === last.end) {
      last.parts.push(c.bytes);
      last.end += c.bytes.length;
    } else segs.push({ address: c.address, parts: [c.bytes], end: c.address + c.bytes.length });
  }
  return segs.map((s) => {
    const bytes = new Uint8Array(s.end - s.address);
    let o = 0;
    for (const p of s.parts) {
      bytes.set(p, o);
      o += p.length;
    }
    return { address: s.address, bytes };
  });
}

export function parseIntelHexSegments(text: string): HexSegment[] {
  return recordsToSegments(parseIntelHex(text));
}

export function serializeSegments(
  segments: readonly HexSegment[],
  opts: BuildOptions & SerializeOptions = {},
): string {
  return serializeRecords(segmentsToRecords(segments, opts), opts);
}
