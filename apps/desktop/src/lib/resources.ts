import type { ResourceKind, ResourceReport } from '@fxstudio/contracts';

/** `insclks` first: it is the limit users hit first, so the UI shows it most prominently. */
export const RESOURCE_ORDER: ResourceKind[] = [
  'insclks',
  'instructions',
  'coreRegs',
  'mregs',
  'delayWords',
  'sineLfos',
  'rampLfos',
];

/** Beginner wording first; `expert` is shown one click deeper. */
export const RESOURCE_INFO: Record<ResourceKind, { label: string; beginner: string; expert: string }> = {
  insclks: {
    label: 'Time per sample',
    beginner:
      "Every instruction takes a little time. The chip has a fixed amount of time to process each sample of sound. Fill this bar and the effect can't run.",
    expert: 'Execution clocks (INSCLKs) used per sample vs. the budget at the current sample rate.',
  },
  instructions: {
    label: 'Program space',
    beginner: 'Room for the list of instructions (steps) the chip follows. Every block adds a few steps.',
    expert: 'Instruction slots in program memory, executed once per sample.',
  },
  coreRegs: {
    label: 'Scratch slots',
    beginner: 'A few fast slots the chip uses to hold numbers while it works. They run out quickly.',
    expert: 'Core registers.',
  },
  mregs: {
    label: 'Memory slots',
    beginner: 'Slots that remember numbers from one moment to the next, like where a filter was.',
    expert: 'RAM-based registers (MREGs).',
  },
  delayWords: {
    label: 'Echo memory',
    beginner: 'Memory for storing sound to play back later. Long echoes and reverbs use lots of it.',
    expert: 'Delay RAM, in words.',
  },
  sineLfos: {
    label: 'Smooth wobblers',
    beginner: 'Built-in smooth wave makers used for wobble effects like chorus and tremolo.',
    expert: 'Sine LFOs.',
  },
  rampLfos: {
    label: 'Ramp wobblers',
    beginner: 'Built-in saw-wave makers, used for pitch shifting and some special effects.',
    expert: 'Ramp LFOs.',
  },
};

/** Shown on hover (and under the big meter) when the pipeline can't measure a resource (ADR-014). */
export const UNKNOWN_WHY: Partial<Record<ResourceKind, string>> = {
  insclks:
    "The chip's makers haven't published how long each instruction takes yet, so we can't measure this.",
};
export const UNKNOWN_WHY_DEFAULT = "The app can't measure this one yet.";

export type MeterLevel = 'ok' | 'warn' | 'over';

export function meterLevel(used: number, available: number): MeterLevel {
  if (available <= 0) return used > 0 ? 'over' : 'ok';
  if (used > available) return 'over';
  return used / available >= 0.8 ? 'warn' : 'ok';
}

/** Percentage text that never shows a misleading "0%" for a non-zero amount. */
export function percentText(used: number, available: number): string {
  if (available <= 0) return used > 0 ? '100%+' : '0%';
  const pct = (used / available) * 100;
  if (used > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

/** Fraction 0..1 for the bar fill (clamped). */
export function meterFill(used: number, available: number): number {
  if (available <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, used / available);
}

/** Biggest consumers of one resource, descending, ties by node id. Empty for an unknown resource. */
export function topConsumers(
  r: ResourceReport,
  kind: ResourceKind,
  n = 3,
): Array<{ nodeId: string; amount: number }> {
  if (r.unknown?.includes(kind)) return [];
  return Object.entries(r.byNode)
    .map(([nodeId, use]) => ({ nodeId, amount: use[kind] ?? 0 }))
    .filter((x) => Number.isFinite(x.amount) && x.amount > 0)
    .sort((a, b) => b.amount - a.amount || (a.nodeId < b.nodeId ? -1 : 1))
    .slice(0, n);
}
