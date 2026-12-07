import type { ParamDef, Unit } from '@fxstudio/contracts';

/** Short unit suffix shown next to values. */
export function unitLabel(unit: Unit): string {
  switch (unit) {
    case 'none':
      return '';
    case 'ratio':
      return ':1';
    case 'semitones':
      return 'st';
    default:
      return unit;
  }
}

/** Human-readable value with units, e.g. "2.00 kHz", "-6.0 dB", "20 ms". */
export function formatValue(value: number, unit: Unit): string {
  if (!Number.isFinite(value)) return '–';
  switch (unit) {
    case 'Hz':
      return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)} kHz` : `${round(value, 1)} Hz`;
    case 'ms':
      return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${round(value, 1)} ms`;
    case 'dB':
      return `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`;
    case '%':
      return `${round(value, 1)} %`;
    case 'none':
      return String(round(value, 3));
    default:
      return `${round(value, 2)} ${unitLabel(unit)}`;
  }
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Map a param value to a 0..1 slider position honouring its taper (log for Hz, etc.). */
export function toSlider(p: ParamDef, value: number): number {
  const min = p.min ?? 0;
  const max = p.max ?? 1;
  if (max === min) return 0;
  if (p.taper === 'log' && min > 0) return clamp(Math.log(value / min) / Math.log(max / min), 0, 1);
  return clamp((value - min) / (max - min), 0, 1);
}

/** Inverse of `toSlider`, snapped to `step`. */
export function fromSlider(p: ParamDef, pos: number): number {
  const min = p.min ?? 0;
  const max = p.max ?? 1;
  const t = clamp(pos, 0, 1);
  let v = p.taper === 'log' && min > 0 ? min * (max / min) ** t : min + t * (max - min);
  if (p.step) v = Math.round(v / p.step) * p.step;
  return clamp(Number(v.toFixed(6)), min, max);
}

/** How close (in slider travel, 0..1) a drag must come to the default value to stick to it. */
export const SNAP_TO_DEFAULT = 0.025;

/**
 * `fromSlider`, but a position within SNAP_TO_DEFAULT of the param's default lands exactly on the default, so
 * "back to 0 dB" is easy to hit with a mouse.
 */
export function sliderValue(p: ParamDef, pos: number): number {
  if (typeof p.default === 'number') {
    const d = toSlider(p, p.default);
    if (Math.abs(pos - d) <= SNAP_TO_DEFAULT) return p.default;
  }
  return fromSlider(p, pos);
}
