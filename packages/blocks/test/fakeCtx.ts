import type { BlockDef, CodegenContext, IRLine, Operand } from '@fxstudio/contracts';

/**
 * Minimal CodegenContext for block unit tests (the real one lives in @fxstudio/graph's lowering).
 * Constant params come from `values` (falling back to defaults); ids in `bound` act as bound registers.
 */
export function runCodegen(
  def: BlockDef,
  values: Record<string, number | string | boolean> = {},
  bound: string[] = [],
): IRLine[] {
  const lines: IRLine[] = [];
  const val = (id: string) => {
    const p = def.params.find((x) => x.id === id);
    if (!p) throw new Error(`unknown param ${id}`);
    return values[id] ?? p.default;
  };
  const ctx: CodegenContext = {
    sampleRate: 48000,
    input: (port) => ({ sym: `n::in.${port}` }),
    output: (port) => ({ sym: `n::out.${port}` }),
    param: (id) => {
      if (bound.includes(id)) return { sym: `n::param.${id}` };
      const v = val(id);
      return { imm: typeof v === 'number' ? v : v === true ? 1 : 0 };
    },
    paramValue: (id) => (bound.includes(id) ? undefined : val(id)),
    alloc: (local) => ({ sym: `n::${local}` }),
    emit: (op, ...args: Operand[]) => void lines.push({ op, args }),
    comment: (text) => void lines.push({ comment: text }),
    raw: (text) => void lines.push({ raw: text }),
  };
  def.codegen(ctx);
  return lines;
}
