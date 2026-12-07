import { create } from 'zustand';

export type DockTab = 'code' | 'resources' | 'sim' | 'snapshots' | 'pedal';

/** Small bits of shared UI state (so lessons can, e.g., open the tab they point at). */
export const useUi = create<{ dockTab: DockTab; setDockTab(t: DockTab): void }>()((set) => ({
  dockTab: 'sim',
  setDockTab: (dockTab) => set({ dockTab }),
}));
