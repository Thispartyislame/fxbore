import type { Diagnostic } from '@fxstudio/contracts';

/**
 * Structural Intel HEX validation (the generic Intel HEX format, not anything FXCore-specific).
 *
 * This checks only that the text is well-formed Intel HEX: every record starts with ':', has an even
 * number of hex digits, a length byte that matches the payload, a valid record type (00..05), a correct
 * two's-complement checksum, and that the file ends with exactly one EOF (01) record.
 *
 * It deliberately knows nothing about which addresses an FXCore image uses: that layout belongs to A1 and
 * must come from the official documents (rule zero).
 */

export interface HexRecord {
  /** 1-based line number in the source text. */
  line: number;
  type: number;
  address: number;
  data: Uint8Array;
}

export type HexValidation =
  { ok: true; records: HexRecord[]; dataBytes: number } | { ok: false; diagnostics: Diagnostic[] };

/** Expected payload length for the fixed-size record types. */
const FIXED_LENGTH: Readonly<Record<number, number>> = { 0x01: 0, 0x02: 2, 0x03: 4, 0x04: 2, 0x05: 4 };

const HEX_DIGITS = /^[0-9A-Fa-f]*$/;

function bad(line: number, detail: string): Diagnostic {
  return {
    severity: 'error',
    code: 'HEX_MALFORMED',
    message: "This program file is damaged or isn't a program file, so it wasn't sent to the pedal.",
    detail,
    line,
  };
}

export function validateIntelHex(text: string): HexValidation {
  const diagnostics: Diagnostic[] = [];
  const records: HexRecord[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  let eofLine = 0;
  let dataBytes = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = (lines[i] ?? '').trim();
    if (raw === '') continue;

    if (eofLine !== 0) {
      diagnostics.push(bad(lineNo, `Record after the end-of-file record on line ${eofLine}.`));
      break;
    }
    if (!raw.startsWith(':')) {
      diagnostics.push(bad(lineNo, `Record does not start with ':'.`));
      continue;
    }
    const body = raw.slice(1);
    if (!HEX_DIGITS.test(body) || body.length % 2 !== 0) {
      diagnostics.push(bad(lineNo, 'Record contains non-hex characters or an odd number of digits.'));
      continue;
    }
    if (body.length < 10) {
      diagnostics.push(bad(lineNo, 'Record is too short (needs length, address, type and checksum).'));
      continue;
    }
    const bytes = new Uint8Array(body.length / 2);
    for (let b = 0; b < bytes.length; b++) bytes[b] = parseInt(body.slice(b * 2, b * 2 + 2), 16);

    const len = bytes[0]!;
    if (bytes.length !== len + 5) {
      diagnostics.push(
        bad(lineNo, `Length byte says ${len} data bytes but the record holds ${bytes.length - 5}.`),
      );
      continue;
    }
    let sum = 0;
    for (const v of bytes) sum = (sum + v) & 0xff;
    if (sum !== 0) {
      diagnostics.push(bad(lineNo, 'Checksum mismatch.'));
      continue;
    }
    const type = bytes[3]!;
    if (type > 0x05) {
      diagnostics.push(bad(lineNo, `Unknown record type 0x${type.toString(16).padStart(2, '0')}.`));
      continue;
    }
    const fixed = FIXED_LENGTH[type];
    if (fixed !== undefined && len !== fixed) {
      diagnostics.push(bad(lineNo, `Record type 0x0${type} must carry ${fixed} data bytes, not ${len}.`));
      continue;
    }
    const address = (bytes[1]! << 8) | bytes[2]!;
    records.push({ line: lineNo, type, address, data: bytes.slice(4, 4 + len) });
    if (type === 0x00) dataBytes += len;
    if (type === 0x01) eofLine = lineNo;
  }

  if (diagnostics.length === 0 && records.length === 0) {
    diagnostics.push(bad(1, 'The file is empty.'));
  } else if (diagnostics.length === 0 && eofLine === 0) {
    diagnostics.push(bad(lines.length, 'Missing end-of-file (type 01) record.'));
  }
  return diagnostics.length > 0 ? { ok: false, diagnostics } : { ok: true, records, dataBytes };
}
