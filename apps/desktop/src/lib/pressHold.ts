/**
 * A press button's timing (ADR-029): the virtual pedal's press switches are down only while held. The audio
 * engine reads the controls once per block of samples, so a press shorter than a block (a fast click, or a
 * test's click) could be missed altogether. Each press is therefore held for at least `minMs`, a bit like a
 * real footswitch's debounce. A `click` that no pointer or key press came before (a screen reader activating
 * the button) is turned into one whole press.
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
