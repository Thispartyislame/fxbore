/** What the app shows when it opens (after the first-run welcome): the Home screen, or straight to the editor. */
export type StartScreen = 'home' | 'editor';

export const START_SCREEN_KEY = 'fxstudio.startScreen';

export function getStartScreen(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): StartScreen {
  try {
    return storage?.getItem(START_SCREEN_KEY) === 'editor' ? 'editor' : 'home';
  } catch {
    return 'home';
  }
}

export function setStartScreen(
  s: StartScreen,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(START_SCREEN_KEY, s);
  } catch {
    // Storage blocked: the choice just isn't remembered.
  }
}
