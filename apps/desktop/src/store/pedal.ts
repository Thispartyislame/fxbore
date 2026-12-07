import { useStore } from 'zustand';
import { createSandboxBackend, isDesktopApp } from '../services.ts';
import { createPedalStore, type PedalState } from '../lib/pedal.ts';

/**
 * The app's one pedal store. The Sandbox backend reaches USB drives through the desktop shell; in a plain
 * browser `desktop` is false and the panel offers a download instead.
 */
export const pedalStore = createPedalStore(createSandboxBackend(), { desktop: isDesktopApp() });

export function usePedal<T>(select: (s: PedalState) => T): T {
  return useStore(pedalStore, select);
}
