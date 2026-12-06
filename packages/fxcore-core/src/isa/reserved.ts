/**
 * "Other Reserved Words and their value" (IS v1.2 pp.41-43): constants the assembler defines for
 * building CHR/PITCH/SET selectors and FLAGS/PIN/SWITCH/BOOTSTAT masks. Keys are lower case.
 *
 * Note: FLAGS bit 0 (TAPDB, DS_V1 p.11) has no reserved-word value in the IS; the official assembler
 * calls it TAPLVL (see below).
 */
export const RESERVED_WORD_SOURCE = 'IS v1.2 pp.41-43';

const entries: [string, number][] = [
  // CHR selector (p.41-42)
  ['lfo0', 0x0000],
  ['lfo1', 0x0002],
  ['lfo2', 0x0004],
  ['lfo3', 0x0006],
  ['sin', 0x00],
  ['cos', 0x01],
  ['pos', 0x00],
  ['neg', 0x08],
  // PITCH selector (p.42)
  ['rmp0', 0x00],
  ['rmp1', 0x01],
  ['l512', 0x00],
  ['l1024', 0x04],
  ['l2048', 0x08],
  ['l4096', 0x0c],
  ['xf0', 0x00],
  ['xf1', 0x10],
  ['xf2', 0x20],
  ['xf3', 0x30],
  // SET selector (p.42)
  ['user0', 0x00],
  ['user1', 0x20],
  // FLAGS masks (p.42)
  ['out3oflo', 0x8000],
  ['out2oflo', 0x4000],
  ['out1oflo', 0x2000],
  ['out0oflo', 0x1000],
  ['in3oflo', 0x0800],
  ['in2oflo', 0x0400],
  ['in1oflo', 0x0200],
  ['in0oflo', 0x0100],
  ['tb2ntb1', 0x0020],
  ['tapstky', 0x0010],
  ['newtt', 0x0008],
  ['tapre', 0x0004],
  ['tappe', 0x0002],
  // Not in the IS list, but the official assembler resolves it to 0x0001 (golden prg06_flanger.lst,
  // line 44: "TAPLVL(0x0001)"): the debounced tap level, FLAGS bit 0 (TAPDB in DS_V1 p.11).
  ['taplvl', 0x0001],
  // PIN masks (p.42)
  ['sw0', 0x0001],
  ['sw1', 0x0002],
  ['sw2', 0x0004],
  ['sw3', 0x0008],
  ['sw4', 0x0010],
  ['tap', 0x0040],
  // SWITCH masks (p.42-43)
  ['sw0db', 0x0001],
  ['sw1db', 0x0002],
  ['sw2db', 0x0004],
  ['sw3db', 0x0008],
  ['sw4db', 0x0010],
  ['sw0re', 0x0020],
  ['sw1re', 0x0040],
  ['sw2re', 0x0080],
  ['sw3re', 0x0100],
  ['sw4re', 0x0200],
  ['sw0pe', 0x0400],
  ['sw1pe', 0x0800],
  ['sw2pe', 0x1000],
  ['sw3pe', 0x2000],
  ['sw4pe', 0x4000],
  // BOOTSTAT masks (p.43); PRn are 16-bit, shift them up by 16 yourself (DS_V1 p.12)
  ['pllrange0', 0x0001],
  ['pllrange1', 0x0002],
  ['mns', 0x0004],
  ['i2ca0', 0x0008],
  ['i2ca1', 0x0010],
  ['i2ca2', 0x0020],
  ['i2ca3', 0x0040],
  ['i2ca4', 0x0080],
  ['i2ca5', 0x0100],
  ['i2ca6', 0x0200],
  ...Array.from({ length: 16 }, (_, i): [string, number] => [`pr${i}`, 1 << i]),
];

export const RESERVED_WORDS: ReadonlyMap<string, number> = new Map(entries);

export function reservedWordValue(name: string): number | undefined {
  return RESERVED_WORDS.get(name.toLowerCase());
}
