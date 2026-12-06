/**
 * Public toolchain surface (contracts `Toolchain`): FXCore assembly source -> instruction words
 * (FX Core Instruction Set v1.2) -> official .hex container (see hex/image.ts).
 */
import type { AssembleResult, ProgramImage, Toolchain } from '@fxstudio/contracts';
import { disassembleWords } from './asm/disasm.ts';
import { encodeProgram } from './asm/encoder.ts';
import { parseFxc } from './asm/parser.ts';
import { buildSections, hexToImage, sectionsDigest, sectionsToHex } from './hex/image.ts';

export const toolchain: Toolchain = {
  assemble(source: string, opts?: { name?: string }): AssembleResult {
    const parsed = parseFxc(source);
    const diagnostics = [...parsed.diagnostics];
    if (diagnostics.some((d) => d.severity === 'error')) return { listing: [], diagnostics };
    const enc = encodeProgram(parsed.ast);
    diagnostics.push(...enc.diagnostics);
    diagnostics.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    if (diagnostics.some((d) => d.severity === 'error')) return { listing: enc.listing, diagnostics };
    const sections = buildSections(enc.words, enc.presets);
    const image: ProgramImage = {
      imageVersion: 1,
      name: opts?.name ?? 'program',
      instructions: enc.words,
      presets: enc.presets,
      sections,
      digest: sectionsDigest(sections),
    };
    return { image, listing: enc.listing, diagnostics };
  },
  disassemble(image: ProgramImage): string {
    return disassembleWords(image.instructions).text;
  },
  toHex(image: ProgramImage): string {
    return sectionsToHex(image.sections);
  },
  fromHex(hex: string): ProgramImage {
    return hexToImage(hex);
  },
};
