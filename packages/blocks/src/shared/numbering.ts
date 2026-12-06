import type { ParamBinding } from '@fxstudio/contracts';

/**
 * Knob and switch numbers are shown 1-based to the user (the simulator panel says "Knob 1".."Knob 6"), while
 * the chip names them POT0..POT5 and SW0..SW4 (IS v1.2 p.40, p.42). Version 1 of control.pot and
 * control.switch stored the 0-based chip number in `index`; version 2 stores the 1-based user number.
 * This migrates a v1 `index` const by adding one. Anything else is left alone.
 */
export function migrateIndexToOneBased(
  params: Record<string, ParamBinding>,
  fromVersion: number,
): Record<string, ParamBinding> {
  const b = params['index'];
  if (fromVersion >= 2 || !b || b.kind !== 'const' || typeof b.value !== 'number') return { ...params };
  return { ...params, index: { kind: 'const', value: b.value + 1 } };
}

/** User number (1-based) -> chip number (0-based), clamped to 0..count-1 and rounded. */
export function chipIndex(userNumber: unknown, count: number): number {
  const n = Math.round(Number(userNumber ?? 1)) - 1;
  return Math.max(0, Math.min(count - 1, Number.isFinite(n) ? n : 0));
}
