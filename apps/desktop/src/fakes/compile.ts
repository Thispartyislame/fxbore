/**
 * FAKE compile(ir) for UI development. Lowering is real (@fxstudio/graph); this step stands in for A1's
 * allocator/codegen backend. It prints the IR as text with `origin`s, but symbols are NOT allocated to
 * registers and the resource numbers are estimates (1 INSCLK per instruction is a placeholder).
 * The listing is labelled as placeholder output and is not assemblable.
 */
import type {
  AsmLine,
  AsmProgram,
  ChipLimits,
  Diagnostic,
  IR,
  Operand,
  ResourceKind,
  ResourceReport,
} from '@fxstudio/contracts';

export interface CompileResult {
  asm: AsmProgram;
  report: ResourceReport;
  diagnostics: Diagnostic[];
}

/** Placeholder: real per-instruction clock costs come from the instruction-set document via A1. */
const FAKE_INSCLKS_PER_OP = 1;

export const PLACEHOLDER_BANNER =
  '; PLACEHOLDER listing: block code from the real lowering, but registers are not allocated yet. Not assemblable.';

export function availableFrom(limits: ChipLimits, sampleRate: number): Record<ResourceKind, number> {
  return {
    instructions: limits.instructions.value,
    insclks: limits.insclksPerSample(sampleRate).value,
    coreRegs: limits.coreRegisters.value,
    mregs: limits.mregs.value,
    delayWords: limits.delayMemoryWords.value,
    sineLfos: limits.sineLfos.value,
    rampLfos: limits.rampLfos.value,
  };
}

const emptyUsage = (): Record<ResourceKind, number> => ({
  instructions: 0,
  insclks: 0,
  coreRegs: 0,
  mregs: 0,
  delayWords: 0,
  sineLfos: 0,
  rampLfos: 0,
});

function fmt(op: Operand): string {
  if ('sym' in op) return `{${op.sym}}`;
  if ('phys' in op) return op.phys;
  if ('imm' in op) return String(Math.round(op.imm * 1e6) / 1e6);
  return op.label;
}

/**
 * @param ownerOf maps a (possibly hidden) instance id to the user-visible node it belongs to, so the
 *   code pane can highlight a hidden pot's lines under the block that owns it.
 */
export function fakeCompile(
  ir: IR,
  limits: ChipLimits,
  ownerOf: (nodeId: string) => string = (id) => id,
): CompileResult {
  const lines: AsmLine[] = [{ text: `; ${ir.name || 'Untitled'}` }, { text: PLACEHOLDER_BANNER }];
  const used = emptyUsage();
  const byNode: ResourceReport['byNode'] = {};

  for (const inst of ir.instances) {
    const nodeId = ownerOf(inst.nodeId);
    const origin = { nodeId, blockType: inst.blockType };
    const use = (byNode[nodeId] ??= {});
    const bump = (k: ResourceKind, n: number) => {
      use[k] = (use[k] ?? 0) + n;
      used[k] += n;
    };
    lines.push({ text: `; --- ${inst.blockType} (${inst.nodeId})`, origin });
    for (const l of inst.code) {
      if ('op' in l) {
        bump('instructions', 1);
        bump('insclks', FAKE_INSCLKS_PER_OP);
        const c = l.comment ? `  ; ${l.comment}` : '';
        lines.push({ text: `    ${l.op.padEnd(10)}${l.args.map(fmt).join(', ')}${c}`, origin });
      } else if ('raw' in l) {
        lines.push({ text: l.raw, origin });
      } else {
        lines.push({ text: `    ; ${l.comment}`, origin });
      }
    }
    for (const r of inst.resources) {
      if (r.cls === 'coreReg') bump('coreRegs', 1);
      else if (r.cls === 'mreg') bump('mregs', 1);
      else if (r.cls === 'delay') bump('delayWords', r.size ?? 0);
      else if (r.cls === 'sineLfo') bump('sineLfos', 1);
      else bump('rampLfos', 1);
    }
  }

  const available = availableFrom(limits, ir.sampleRate);
  const diagnostics: Diagnostic[] = [];
  for (const k of Object.keys(used) as ResourceKind[]) {
    if (used[k] > available[k]) {
      diagnostics.push({
        severity: 'warning',
        code: 'RES_ESTIMATE_OVER',
        message: `By a rough estimate, this patch may need more of the chip than it has (${k}). The real check comes with the real compiler.`,
        detail: `Placeholder estimate: ${k} ${used[k]} > ${available[k]} (registers not shared yet).`,
      });
    }
  }

  return { asm: { name: ir.name, lines }, report: { used, available, byNode }, diagnostics };
}
