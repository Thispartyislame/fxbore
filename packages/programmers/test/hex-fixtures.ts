/** Self-made, generic Intel HEX fixtures (not FXCore images; no layout is implied). */

export function record(type: number, address: number, data: number[]): string {
  const bytes = [data.length, (address >> 8) & 0xff, address & 0xff, type, ...data];
  const sum = bytes.reduce((a, b) => (a + b) & 0xff, 0);
  const checksum = (0x100 - sum) & 0xff;
  return ':' + [...bytes, checksum].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
}

export const EOF = ':00000001FF';

/** A small well-formed file: two data records and EOF, CRLF line endings. */
export const GOOD_HEX = [record(0, 0x0000, [1, 2, 3, 4]), record(0, 0x0004, [5, 6, 7, 8]), EOF, ''].join(
  '\r\n',
);

export function goodHexWith(marker: number): string {
  return [record(0, 0x0000, [marker & 0xff, 0, 0, 0]), EOF, ''].join('\n');
}
