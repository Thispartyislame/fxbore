import type { PlayerPayload } from '@fxstudio/contracts';

/**
 * The switches (0-based, ascending, once each) the player shows as press buttons (ADR-029): the payload's
 * `pressSwitches`, keeping only whole numbers 0..4. Anything else is ignored, and a file made before the field
 * existed (contracts < 0.11.0) gets none, so every switch latches as before.
 */
export function pressSwitchesOf(payload: Pick<PlayerPayload, 'pressSwitches'>): number[] {
  const raw: unknown = payload.pressSwitches;
  if (!Array.isArray(raw)) return [];
  const ok = raw.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4);
  return [...new Set(ok)].sort((a, b) => a - b);
}

/*
 * A press button's timing, the same as the desktop app's (apps/desktop/src/lib/pressHold.ts): the engine reads
 * the controls once per block of samples, so each press is held for at least MIN_PRESS_MS and a fast click is
 * never missed. A click with no pointer or key press before it (a screen reader) is one whole press.
 */
export const MIN_PRESS_MS = 40;

/** A click this soon after a release belongs to that press. */
const CLICK_AFTER_MS = 500;

export interface PressHold {
  /** Pointer down, or Space/Enter down. */
  press(): void;
  /** Pointer up or cancelled, key up, or focus lost. Does nothing if not down. */
  release(): void;
  /** The button's click event: a whole press only if nothing above started one. */
  click(): void;
}

export function createPressHold(
  set: (down: boolean) => void,
  minMs = MIN_PRESS_MS,
  now: () => number = () => performance.now(),
): PressHold {
  let downAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let releasedAt = -Infinity;
  const press = () => {
    if (downAt !== null) return;
    downAt = now();
    // A release still waiting (a click just before) merges with this press: the button stays down.
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    set(true);
  };
  const release = () => {
    if (downAt === null) return;
    releasedAt = now();
    const left = minMs - (releasedAt - downAt);
    downAt = null;
    if (left <= 0) {
      set(false);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      set(false);
    }, left);
  };
  return {
    press,
    release,
    click() {
      // The click that ends a pointer or key press comes right after its release.
      if (downAt !== null || timer !== undefined || now() - releasedAt < CLICK_AFTER_MS) return;
      press();
      release();
    },
  };
}
