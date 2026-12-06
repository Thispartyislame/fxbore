/**
 * Text forms the official assembler accepts (checked with FXCoreCmdAsm 2026.1, see test/probes and
 * test/compile-official.test.ts):
 * - a fraction must be written with a decimal point (`0.5`, `-1.0`); a bare whole number in a preset is raw
 *   bits instead (probes p03, p16), so `-1` and `-1.0` give different presets;
 * - exponent notation (`2.5e-1`) is rejected in operands and presets (probes e03, e07);
 * - a whole-number field must not be given a bare decimal literal (probe e01);
 * - names follow C rules: letters, digits and `_`, not starting with a digit (IS v1.2 p.52).
 */
import { isPredefinedName } from '../asm/names.ts';
import { lookupIsa } from '../isa/table.ts';

/** A number with a decimal point and no exponent, that parses back to exactly `v`. */
export function fractionText(v: number): string {
  if (Object.is(v, -0)) return '0.0';
  if (Number.isInteger(v)) return `${v}.0`;
  let s = String(v);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (m) {
    // String() gives the shortest digits that parse back to `v`; move the point instead of using an exponent.
    const [, sign, lead, rest = '', exp] = m as unknown as [
      string,
      string,
      string,
      string | undefined,
      string,
    ];
    const digits = lead + rest;
    const point = 1 + Number(exp);
    if (point <= 0) s = `${sign}0.${'0'.repeat(-point)}${digits}`;
    else if (point >= digits.length) s = `${sign}${digits}${'0'.repeat(point - digits.length)}.0`;
    else s = `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  return s;
}

/** A whole number as plain decimal digits. */
export function integerText(v: number): string {
  return Object.is(v, -0) ? '0' : String(v);
}

/** Sanitize free text for a `;` comment: one line, printable ASCII only. */
export function commentText(s: string): string {
  return s.replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?');
}

/** Build a unique, assembler-safe identifier (lower case) from parts. */
export function makeNamer(): (prefix: string, ...parts: string[]) => string {
  const used = new Set<string>();
  return (prefix, ...parts) => {
    const body = parts
      .map((p) => p.toLowerCase().replace(/[^a-z0-9_]+/g, '_'))
      .join('_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    const base = `${prefix}_${body || 'x'}`;
    let name = base;
    for (let n = 2; used.has(name) || isPredefinedName(name) || lookupIsa(name); n++) name = `${base}_${n}`;
    used.add(name);
    return name;
  };
}
