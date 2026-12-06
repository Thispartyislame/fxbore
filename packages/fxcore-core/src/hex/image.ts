/**
 * FXCore program image <-> official .hex container.
 *
 * Layout, verified against the 20 official FXCoreCmdAsm 2026.1 golden files (docs/FXCORE_FACTS.md
 * "Official tools"; ADR-012) and the "Communicating with the FXCore" document:
 * - four regions at fixed addresses, each = data words (little-endian) + LE 16-bit sum of the data bytes:
 *   0x0000 MREG presets (always 128 words), 0x0800 CREG presets (16 words), 0x1000 SFR presets
 *   (12 words), 0x1800 program (one word per instruction);
 * - Intel HEX record types 00 and 01 only, 64 data bytes per record, upper-case, LF line endings.
 * SFR block word layout (verified on golden files + probes): 0 = POT0_K..POT5_K, 5 bits each from bit 0;
 * 1-4 LFO0-3_F; 5-6 RAMP0-1_F; 7 MAXTEMPO; 8 TAPTEMPO; 9 = TAPDBRLD<31:16>|TAPSTKRLD<15:0>;
 * 10 = PRGDBRLD<31:16>|SWDBRLD<15:0>; 11 = OFLRLD<15:0>.
 */
import type { ImageSection, PresetValue, ProgramImage } from '@fxstudio/contracts';
import { parseIntelHexSegments, serializeSegments } from './intelHex.ts';
import { sha256Hex } from '../util/sha256.ts';

export const REGION_ADDRESS = { mreg: 0x0000, creg: 0x0800, sfr: 0x1000, program: 0x1800 } as const;
export type RegionId = keyof typeof REGION_ADDRESS;
const REGION_ORDER: readonly RegionId[] = ['mreg', 'creg', 'sfr', 'program'];

export const HEX_RECORD_BYTES = 64;
export const HEX_EOL = '\n';

/** SFR preset defaults the official assembler writes when a program sets nothing (golden listings). */
export const SFR_DEFAULTS: Readonly<Record<string, number>> = {
  pot0_k: 10,
  pot1_k: 10,
  pot2_k: 10,
  pot3_k: 10,
  pot4_k: 10,
  pot5_k: 10,
  lfo0_f: 0,
  lfo1_f: 0,
  lfo2_f: 0,
  lfo3_f: 0,
  ramp0_f: 0,
  ramp1_f: 0,
  maxtempo: 32767,
  taptempo: 0,
  tapstkrld: 36000,
  tapdbrld: 480,
  swdbrld: 480,
  prgdbrld: 2400,
  oflrld: 960,
};

/** Pack the 12 SFR header words from preset values (lower-case names, raw bits). */
export function packSfrWords(values: Readonly<Record<string, number>>): Uint32Array {
  const v = (n: string): number => (values[n] ?? SFR_DEFAULTS[n] ?? 0) >>> 0;
  const w = new Uint32Array(12);
  let pots = 0;
  for (let i = 0; i < 6; i++) pots |= (v(`pot${i}_k`) & 0x1f) << (5 * i);
  w[0] = pots >>> 0;
  for (let i = 0; i < 4; i++) w[1 + i] = v(`lfo${i}_f`);
  w[5] = v('ramp0_f');
  w[6] = v('ramp1_f');
  w[7] = v('maxtempo');
  w[8] = v('taptempo');
  w[9] = (((v('tapdbrld') & 0xffff) << 16) | (v('tapstkrld') & 0xffff)) >>> 0;
  w[10] = (((v('prgdbrld') & 0xffff) << 16) | (v('swdbrld') & 0xffff)) >>> 0;
  w[11] = v('oflrld') & 0xffff;
  return w;
}

export function unpackSfrWords(w: Uint32Array): Record<string, number> {
  const out: Record<string, number> = {};
  const w0 = w[0] ?? 0;
  for (let i = 0; i < 6; i++) out[`pot${i}_k`] = (w0 >>> (5 * i)) & 0x1f;
  for (let i = 0; i < 4; i++) out[`lfo${i}_f`] = w[1 + i] ?? 0;
  out['ramp0_f'] = w[5] ?? 0;
  out['ramp1_f'] = w[6] ?? 0;
  out['maxtempo'] = w[7] ?? 0;
  out['taptempo'] = w[8] ?? 0;
  out['tapstkrld'] = (w[9] ?? 0) & 0xffff;
  out['tapdbrld'] = (w[9] ?? 0) >>> 16;
  out['swdbrld'] = (w[10] ?? 0) & 0xffff;
  out['prgdbrld'] = (w[10] ?? 0) >>> 16;
  out['oflrld'] = (w[11] ?? 0) & 0xffff;
  return out;
}

function wordsLE(words: ArrayLike<number>): Uint8Array {
  const b = new Uint8Array(words.length * 4);
  for (let i = 0; i < words.length; i++) {
    const x = (words[i] as number) >>> 0;
    b[i * 4] = x & 0xff;
    b[i * 4 + 1] = (x >>> 8) & 0xff;
    b[i * 4 + 2] = (x >>> 16) & 0xff;
    b[i * 4 + 3] = (x >>> 24) & 0xff;
  }
  return b;
}

function byteSum(b: Uint8Array): number {
  let s = 0;
  for (const x of b) s += x;
  return s & 0xffff;
}

/** Region bytes = data + LE16 checksum. */
function withChecksum(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 2);
  out.set(data);
  const s = byteSum(data);
  out[data.length] = s & 0xff;
  out[data.length + 1] = s >>> 8;
  return out;
}

/** Build the four byte-exact sections (data + checksum) from words and presets. */
export function buildSections(instructions: Uint32Array, presets: readonly PresetValue[]): ImageSection[] {
  const creg = new Uint32Array(16);
  const mreg = new Uint32Array(128);
  const sfr: Record<string, number> = {};
  for (const p of presets) {
    const t = p.target.toLowerCase();
    const mr = /^mr(\d+)$/.exec(t);
    const r = /^r(\d+)$/.exec(t);
    if (mr) mreg[Number(mr[1])] = p.raw >>> 0;
    else if (r) creg[Number(r[1])] = p.raw >>> 0;
    else sfr[t] = p.raw >>> 0;
  }
  return [
    { id: 'mreg', bytes: withChecksum(wordsLE(mreg)) },
    { id: 'creg', bytes: withChecksum(wordsLE(creg)) },
    { id: 'sfr', bytes: withChecksum(wordsLE(packSfrWords(sfr))) },
    { id: 'program', bytes: withChecksum(wordsLE(instructions)) },
  ];
}

export function sectionsDigest(sections: readonly ImageSection[]): string {
  const parts: number[] = [];
  for (const s of sections) {
    for (let i = 0; i < s.id.length; i++) parts.push(s.id.charCodeAt(i) & 0xff);
    parts.push(0);
    const n = s.bytes.length;
    parts.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    for (const b of s.bytes) parts.push(b);
  }
  return sha256Hex(Uint8Array.from(parts));
}

export function sectionsToHex(sections: readonly ImageSection[]): string {
  const segs = REGION_ORDER.map((id) => {
    const s = sections.find((x) => x.id === id);
    if (!s) throw new Error(`program image has no "${id}" section`);
    return { address: REGION_ADDRESS[id], bytes: s.bytes };
  });
  return serializeSegments(segs, { bytesPerRecord: HEX_RECORD_BYTES, eol: HEX_EOL });
}

function readWordsLE(b: Uint8Array): Uint32Array {
  const w = new Uint32Array(Math.floor(b.length / 4));
  for (let i = 0; i < w.length; i++) {
    w[i] =
      ((b[i * 4] as number) |
        ((b[i * 4 + 1] as number) << 8) |
        ((b[i * 4 + 2] as number) << 16) |
        ((b[i * 4 + 3] as number) << 24)) >>>
      0;
  }
  return w;
}

/** Parse an official-format .hex back into a ProgramImage. Throws on layout or checksum errors. */
export function hexToImage(hex: string, name = 'program'): ProgramImage {
  const segs = parseIntelHexSegments(hex);
  const sections: ImageSection[] = [];
  for (const id of REGION_ORDER) {
    const seg = segs.find((s) => s.address === REGION_ADDRESS[id]);
    if (!seg) throw new Error(`.hex has no ${id} region at 0x${REGION_ADDRESS[id].toString(16)}`);
    if (seg.bytes.length < 2 || (seg.bytes.length - 2) % 4 !== 0)
      throw new Error(`${id} region has a bad length`);
    const data = seg.bytes.subarray(0, seg.bytes.length - 2);
    const stored =
      (seg.bytes[seg.bytes.length - 2] as number) | ((seg.bytes[seg.bytes.length - 1] as number) << 8);
    if (stored !== byteSum(data)) throw new Error(`${id} region checksum mismatch`);
    sections.push({ id, bytes: seg.bytes.slice() });
  }
  const data = (id: RegionId): Uint32Array => {
    const b = (sections.find((s) => s.id === id) as ImageSection).bytes;
    return readWordsLE(b.subarray(0, b.length - 2));
  };
  const presets: PresetValue[] = [];
  data('creg').forEach((raw, i) => raw && presets.push({ target: `r${i}`, raw }));
  data('mreg').forEach((raw, i) => raw && presets.push({ target: `mr${i}`, raw }));
  const sfr = unpackSfrWords(data('sfr'));
  for (const [k, v] of Object.entries(sfr)) if (v !== SFR_DEFAULTS[k]) presets.push({ target: k, raw: v });
  return {
    imageVersion: 1,
    name,
    instructions: data('program'),
    presets,
    sections,
    digest: sectionsDigest(sections),
  };
}
