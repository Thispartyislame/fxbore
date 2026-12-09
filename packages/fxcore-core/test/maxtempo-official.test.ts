/**
 * `.sreg maxtempo <value>` (MAXTEMPO, SFR 44, header SFR word 7) vs the official FXCoreCmdAsm 2026.1.
 * Facts: MAXTEMPO is a 32-bit settable SFR (IS v1.2 p.41),
 * its header slot is SFR word 7 ("Communicating with the FXCore" p.4), and the official default is 32767
 * (all 20 golden listings). Every value below must give the same accept/reject outcome as the official tool
 * and, when accepted, byte-identical .hex. Also checks that compile() turns an IR preset on MAXTEMPO into
 * the same `.sreg` line. Runs only where dotnet and the official tool are installed; outputs are cached under
 * $FXCORE_REFERENCE_DIR/compile-cache (never committed, ADR-004).
 */
import type { IR } from '@fxstudio/contracts';
import { describe, expect, it } from 'vitest';
import { compile, MAXTEMPO_PRESET_SYM } from '../src/compile.ts';
import { diffHex } from '../src/golden/harness.ts';
import { toolchain } from '../src/toolchain.ts';
import { assembleOfficial, HAVE_OFFICIAL_ASM, OFFICIAL_ASM } from './official.ts';
import { REFERENCE_DIR } from './reference.ts';

/** Values the official tool accepts, as written after `.sreg maxtempo`. */
const ACCEPTED = [
  '32767',
  '65535',
  '96000',
  '1920000',
  '0',
  '2147483647',
  '-1',
  '-2147483648',
  '0x10000',
  '0x7FFFFFFF',
  '0x80000000',
  '0xFFFFFFFF',
  '0.5',
];
/** Values the official tool refuses (no .hex): S.31 out of range, or more than 32 bits / a decimal past Int32. */
const REJECTED = ['1.5', '2147483648', '4294967295', '4294967296', '-2147483649', '0x100000000'];

const src = (v: string) => `.sreg maxtempo ${v}\ncpy_cc r0, r0\n`;
const key = (v: string) => `maxtempo_${v.replace(/[^A-Za-z0-9]/g, '_')}`;

function presetIr(value: number): IR {
  return {
    irVersion: 1,
    name: 'maxtempo',
    sampleRate: 48000,
    presets: [{ sym: MAXTEMPO_PRESET_SYM, value, format: 'int' }],
    instances: [
      {
        nodeId: 'n',
        blockType: 'test.nop',
        resources: [{ sym: 'n::x', cls: 'coreReg', lifetime: 'sample' }],
        code: [{ op: 'cpy_cc', args: [{ sym: 'n::x' }, { sym: 'n::x' }] }],
      },
    ],
  };
}

describe('MAXTEMPO header preset vs the official assembler', () => {
  if (!HAVE_OFFICIAL_ASM) {
    it.skip(`official assembler or dotnet not found (${OFFICIAL_ASM}; set FXCORE_OFFICIAL_ASM)`, () => {});
    return;
  }

  it('same accept/reject outcome and byte-identical .hex', { timeout: 300_000 }, async () => {
    const programs = new Map<string, string>();
    for (const v of [...ACCEPTED, ...REJECTED]) programs.set(key(v), src(v));
    // compile() output for the values lowering would use.
    for (const n of [32767, 65535, 96000, 1920000]) {
      const r = compile(presetIr(n));
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(r.asm.lines.map((l) => l.text)).toContain(`.sreg MAXTEMPO ${n}`);
      programs.set(`maxtempo_compile_${n}`, r.asm.lines.map((l) => l.text).join('\n') + '\n');
    }
    const official = await assembleOfficial(`${REFERENCE_DIR}/compile-cache`, programs);
    const problems: string[] = [];
    for (const [k, text] of programs) {
      const theirs = official.get(k)?.hex ?? null;
      const ours = toolchain.assemble(text, { name: k });
      const shouldAccept = !REJECTED.some((v) => key(v) === k);
      if ((theirs !== null) !== shouldAccept) problems.push(`${k}: official outcome changed`);
      if (theirs === null) {
        if (ours.image) problems.push(`${k}: official rejected, ours accepted`);
        continue;
      }
      if (!ours.image) {
        problems.push(`${k}: ours rejected: ${ours.diagnostics.map((d) => d.message).join('; ')}`);
        continue;
      }
      const diff = diffHex(theirs, toolchain.toHex(ours.image));
      if (!diff.identical) problems.push(`${k}: ${diff.summary}`);
    }
    expect(problems).toEqual([]);
  });
});
