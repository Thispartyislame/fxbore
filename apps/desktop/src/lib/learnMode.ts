export type LearnMode = 'beginner' | 'experienced';

export const LEARN_MODE_KEY = 'fxstudio.learnMode';

/** null = first launch (no answer yet). */
export function getLearnMode(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): LearnMode | null {
  try {
    const v = storage.getItem(LEARN_MODE_KEY);
    return v === 'beginner' || v === 'experienced' ? v : null;
  } catch {
    return null;
  }
}

export function setLearnMode(
  mode: LearnMode,
  storage: Pick<Storage, 'setItem'> = globalThis.localStorage,
): void {
  try {
    storage.setItem(LEARN_MODE_KEY, mode);
  } catch {
    // Storage unavailable (private mode); the choice just isn't remembered.
  }
}
