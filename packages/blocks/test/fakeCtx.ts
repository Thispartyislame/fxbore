import type {
  BlockDef,
  CodegenContext,
  IRLine,
  IRPreset,
  Operand,
  ResourceRequest,
} from '@fxstudio/contracts';
import { dbToRatio } from '../src/index.ts';

export interface FakeRun {
  lines: IRLine[];
  resources: ResourceRequest[];
  presets: IRPreset[];
}

/**
 * Minimal CodegenContext for block unit tests (the real one lives in @fxstudio/graph's lowering).
 * Constant params come from `values` (falling back to defaults) and are folded like lowering does
 * (dB -> ratio); ids in `bound` act as bound (normalized) registers.
 */
export function run(
  def: BlockDef,
  values: Record<string, number | string | boolean> = {},
  bound: string[] = [],
  sampleRate = 48000,
): FakeRun {
  const lines: IRLine[] = [];
  const resources: ResourceRequest[] = [];
  const presets: IRPreset[] = [];
  const val = (id: string) => {
    const p = def.params.find((x) => x.id === id);
    if (!p) throw new Error(`unknown param ${id}`);
    return values[id] ?? p.default;
  };
  const ctx: CodegenContext & { preset: (t: Operand, v: number, f: string) => void } = {
    sampleRate,
    input: (port) => {
      if (!def.inputs.some((p) => p.id === port)) throw new Error(`unknown input ${port}`);
      return { sym: `n::in.${port}` };
    },
    output: (port) => {
      if (!def.outputs.some((p) => p.id === port)) throw new Error(`unknown output ${port}`);
      return { sym: `n::out.${port}` };
    },
    param: (id) => {
      if (bound.includes(id)) return { sym: `n::param.${id}` };
      const p = def.params.find((x) => x.id === id)!;
      const v = val(id);
      if (typeof v === 'number') return { imm: p.unit === 'dB' ? dbToRatio(v) : v };
      return { imm: v === true ? 1 : 0 };
    },
    paramValue: (id) => (bound.includes(id) ? undefined : val(id)),
    alloc: (local, req) => {
      resources.push({ ...req, sym: `n::${local}` });
      return { sym: `n::${local}` };
    },
    emit: (op, ...args: Operand[]) => void lines.push({ op, args }),
    comment: (text) => void lines.push({ comment: text }),
    raw: (text) => void lines.push({ raw: text }),
    preset: (t, value, format) => void presets.push({ sym: 'sym' in t ? t.sym : '?', value, format }),
  };
  def.codegen(ctx);
  return { lines, resources, presets };
}

export function runCodegen(
  def: BlockDef,
  values: Record<string, number | string | boolean> = {},
  bound: string[] = [],
): IRLine[] {
  return run(def, values, bound).lines;
}

export function ops(lines: IRLine[]): string[] {
  return lines.flatMap((l) => ('op' in l ? [l.op] : []));
}
