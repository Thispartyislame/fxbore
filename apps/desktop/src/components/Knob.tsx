import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { clamp } from '../lib/format.ts';

/** Accessible rotary knob, value 0..1. Drag up/down, arrow keys, PageUp/PageDown, Home/End. */
export function Knob({
  label,
  value,
  onChange,
  testId,
  title,
  used = true,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  testId?: string;
  title?: string;
  /** false dims the knob: nothing in the patch reads it. */
  used?: boolean;
}) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const angle = -135 + value * 270;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    drag.current = { y: e.clientY, v: value };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onChange(clamp(drag.current.v + (drag.current.y - e.clientY) / 150, 0, 1));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowUp: 0.01,
      ArrowRight: 0.01,
      ArrowDown: -0.01,
      ArrowLeft: -0.01,
      PageUp: 0.1,
      PageDown: -0.1,
    };
    if (e.key in steps) onChange(clamp(value + steps[e.key]!, 0, 1));
    else if (e.key === 'Home') onChange(0);
    else if (e.key === 'End') onChange(1);
    else return;
    e.preventDefault();
  };

  return (
    <div className={`knob-wrap${used ? '' : ' is-unused'}`} title={title}>
      <div
        className="knob"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        aria-valuetext={`${Math.round(value * 100)} percent`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={() => onChange(0.5)}
        data-testid={testId}
      >
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="16" className="knob-body" />
          <line
            x1="20"
            y1="20"
            x2="20"
            y2="7"
            className="knob-pointer"
            transform={`rotate(${angle} 20 20)`}
          />
        </svg>
      </div>
      <span className="knob-label">{label}</span>
    </div>
  );
}
