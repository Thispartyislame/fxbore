/**
 * IR -> assembly backend (stub). Allocation and code generation arrive once the instruction set
 * document defines operand rules; for now `compile` returns an empty program and a clear diagnostic.
 */
import type { AsmProgram, Diagnostic, IR, ResourceKind, ResourceReport } from '@fxstudio/contracts';
import { FXCORE_LIMITS } from './chip/limits.ts';

export interface CompileResult {
  asm: AsmProgram;
  report: ResourceReport;
  diagnostics: Diagnostic[];
}

const zero = (): Record<ResourceKind, number> => ({
  instructions: 0,
  insclks: 0,
  coreRegs: 0,
  mregs: 0,
  delayWords: 0,
  sineLfos: 0,
  rampLfos: 0,
});

export function availableResources(sampleRate: number): Record<ResourceKind, number> {
  return {
    instructions: FXCORE_LIMITS.instructions.value,
    insclks: FXCORE_LIMITS.insclksPerSample(sampleRate).value,
    coreRegs: FXCORE_LIMITS.coreRegisters.value,
    mregs: FXCORE_LIMITS.mregs.value,
    delayWords: FXCORE_LIMITS.delayMemoryWords.value,
    sineLfos: FXCORE_LIMITS.sineLfos.value,
    rampLfos: FXCORE_LIMITS.rampLfos.value,
  };
}

export function compile(ir: IR): CompileResult {
  return {
    asm: { name: ir.name, lines: [] },
    report: { used: zero(), available: availableResources(ir.sampleRate), byNode: {} },
    diagnostics: [
      {
        severity: 'error',
        code: 'COMPILE_UNAVAILABLE',
        message: 'Turning your patch into FXCore code is not available yet.',
        detail:
          'The code generator and register allocator are waiting for the FXCore Instruction Set document (operand rules, INSCLK costs).',
      },
    ],
  };
}
