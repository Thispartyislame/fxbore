/** Pure evaluation of lesson `GoalCheck`s against the live PatchGraph (brief §4.6). */
import type { BlockDef, BlockType, GoalCheck, GraphNode, PatchGraph } from '@fxstudio/contracts';

export type Aliases = Readonly<Record<string, string>>;

export interface GoalEnv {
  graph: PatchGraph;
  /** True once the learner pressed Play during this lesson. */
  auditioned: boolean;
  /** Names bound by earlier `hasNode.as` checks, e.g. { gain: 'gain-1' }. */
  aliases: Aliases;
  /** Used to read a param's default when the node stores no binding for it. */
  defs?: ReadonlyMap<BlockType, BlockDef>;
}

export interface GoalResult {
  ok: boolean;
  /** Aliases after this check (new bindings from `hasNode.as` that passed). */
  aliases: Aliases;
}

const resolve = (name: string, aliases: Aliases) => aliases[name] ?? name;

function findNode(g: PatchGraph, id: string): GraphNode | undefined {
  return g.nodes.find((n) => n.id === id);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function evaluateGoal(check: GoalCheck, env: GoalEnv): GoalResult {
  const { graph: g, aliases } = env;
  const fail: GoalResult = { ok: false, aliases };
  switch (check.kind) {
    case 'hasNode': {
      const ofType = g.nodes.filter((n) => n.type === check.type).sort((a, b) => (a.id < b.id ? -1 : 1));
      if (ofType.length === 0) return fail;
      if (!check.as) return { ok: true, aliases };
      const bound = aliases[check.as];
      if (bound && ofType.some((n) => n.id === bound)) return { ok: true, aliases };
      // Prefer a node no other alias already names, so "two gains" can bind two different nodes.
      const taken = new Set(
        Object.entries(aliases)
          .filter(([k]) => k !== check.as)
          .map(([, v]) => v),
      );
      const pick = ofType.find((n) => !taken.has(n.id)) ?? ofType[0]!;
      return { ok: true, aliases: { ...aliases, [check.as]: pick.id } };
    }
    case 'hasEdge': {
      const from = { node: resolve(check.from.node, aliases), port: check.from.port };
      const to = { node: resolve(check.to.node, aliases), port: check.to.port };
      const edge = g.edges.some(
        (e) =>
          e.from.node === from.node &&
          e.from.port === from.port &&
          e.to.node === to.node &&
          e.to.port === to.port,
      );
      if (edge) return { ok: true, aliases };
      // ADR-011: a wire into a param port is stored as a `wire` binding on that param.
      const b = findNode(g, to.node)?.params[to.port];
      const viaBinding = b?.kind === 'wire' && b.from.node === from.node && b.from.port === from.port;
      return { ok: viaBinding, aliases };
    }
    case 'param': {
      const node = findNode(g, resolve(check.node, aliases));
      if (!node) return fail;
      const b = node.params[check.param];
      let value: unknown;
      if (b === undefined)
        value = env.defs?.get(node.type)?.params.find((p) => p.id === check.param)?.default;
      else if (b.kind === 'const') value = b.value;
      else return fail;
      if (value === undefined) return fail;
      if (check.equals !== undefined && !sameValue(value, check.equals)) return fail;
      if (check.min !== undefined && !(typeof value === 'number' && value >= check.min)) return fail;
      if (check.max !== undefined && !(typeof value === 'number' && value <= check.max)) return fail;
      return { ok: true, aliases };
    }
    case 'binding': {
      const node = findNode(g, resolve(check.node, aliases));
      if (!node) return fail;
      const kind = node.params[check.param]?.kind ?? 'const';
      return { ok: kind === check.bindingKind, aliases };
    }
    case 'auditioned':
      return { ok: env.auditioned, aliases };
    case 'all': {
      let cur = aliases;
      for (const c of check.checks) {
        const r = evaluateGoal(c, { ...env, aliases: cur });
        if (!r.ok) return fail;
        cur = r.aliases;
      }
      return { ok: true, aliases: cur };
    }
    case 'any': {
      for (const c of check.checks) {
        const r = evaluateGoal(c, env);
        if (r.ok) return r;
      }
      return fail;
    }
    case 'not':
      // Bindings made inside a negated check are discarded.
      return { ok: !evaluateGoal(check.check, env).ok, aliases };
  }
}
