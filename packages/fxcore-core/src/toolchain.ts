/**
 * Public toolchain surface (contracts `Toolchain`).
 *
 * The front end (lexer, parser, symbol table, diagnostics) is real. Encoding is disabled:
 * instruction encodings, opcodes and the .hex section layout are in the "FXCore Instruction Set"
 * document and the assembler guide, which we do not have yet (rule zero). `assemble` therefore
 * returns source diagnostics plus ASM_ENCODER_UNAVAILABLE, and never an image.
 */
import type { AssembleResult, Diagnostic, ProgramImage, Toolchain } from '@fxstudio/contracts';
import { parseFxc } from './asm/parser.ts';
import { isIsaVerified } from './isa/table.ts';

export const ENCODER_UNAVAILABLE: Diagnostic = {
  severity: 'error',
  code: 'ASM_ENCODER_UNAVAILABLE',
  message:
    'Your program was read and checked, but FXCore Studio cannot turn it into chip code yet. You can still edit it and export the .fxc file.',
  detail:
    'Instruction encodings come from the "FXCore Instruction Set" document, which the project does not have yet. ' +
    'Until every ISA table entry is verified, the encoder is disabled and no ProgramImage is produced.',
};

const unavailable = (what: string): Error =>
  new Error(
    `${what} is not available yet: it needs the FXCore instruction encodings and program image layout ` +
      '(FXCore Instruction Set document / assembler guide), which have not been provided.',
  );

export const toolchain: Toolchain = {
  assemble(source: string): AssembleResult {
    const { diagnostics } = parseFxc(source);
    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    if (!hasErrors && !isIsaVerified()) diagnostics.push({ ...ENCODER_UNAVAILABLE });
    return { listing: [], diagnostics };
  },
  disassemble(_image: ProgramImage): string {
    throw unavailable('Disassembly');
  },
  toHex(_image: ProgramImage): string {
    throw unavailable('FXCore .hex export');
  },
  fromHex(_hex: string): ProgramImage {
    throw unavailable('FXCore .hex import');
  },
};
