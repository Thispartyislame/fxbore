import { create } from 'zustand';
import { getLearnMode, setLearnMode, type LearnMode } from '../lib/learnMode.ts';
import { getStartScreen } from '../lib/startScreen.ts';

export type DockTab = 'code' | 'resources' | 'sim' | 'snapshots' | 'pedal';

/** Small bits of shared UI state (so lessons can, e.g., open the tab they point at). */
export const useUi = create<{
  dockTab: DockTab;
  setDockTab(t: DockTab): void;
  /** null = first launch (the welcome question hasn't been answered). */
  learnMode: LearnMode | null;
  setLearnMode(m: LearnMode): void;
  /** Is the Home screen (main menu) showing? On launch: yes, unless it's the first launch or the user skips it. */
  home: boolean;
  /** The welcome question, shown again on request from Home. */
  welcomeAgain: boolean;
  /** The open project came from a newer app version: saving is turned off. */
  readOnly: boolean;
}>()((set) => {
  const learnMode = typeof localStorage === 'undefined' ? null : getLearnMode();
  return {
    dockTab: 'sim',
    setDockTab: (dockTab) => set({ dockTab }),
    learnMode,
    setLearnMode(m) {
      setLearnMode(m);
      set({ learnMode: m });
    },
    home: learnMode !== null && typeof localStorage !== 'undefined' && getStartScreen() === 'home',
    welcomeAgain: false,
    readOnly: false,
  };
});
