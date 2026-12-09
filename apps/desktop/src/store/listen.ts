/**
 * What the headphones play (Simulator tab): the pedal's two outputs as stereo, or one of them in both ears. A
 * listening choice only: the program, the meters and the real pedal are untouched. Remembered in localStorage.
 */
import { create } from 'zustand';
import { setListenMode, type ListenMode } from '../services.ts';

const KEY = 'fxstudio.listen';
const MODES: readonly ListenMode[] = ['stereo', 'left', 'right'];

function load(): ListenMode {
  if (typeof localStorage === 'undefined') return 'stereo';
  const v = localStorage.getItem(KEY);
  return MODES.includes(v as ListenMode) ? (v as ListenMode) : 'stereo';
}

export const useListen = create<{ mode: ListenMode; setMode(m: ListenMode): void }>()((set) => {
  const mode = load();
  setListenMode(mode);
  return {
    mode,
    setMode(m) {
      setListenMode(m);
      if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, m);
      set({ mode: m });
    },
  };
});

export const LISTEN_LABELS: Record<ListenMode, string> = {
  stereo: 'Stereo (left and right)',
  left: 'Left output in both ears',
  right: 'Right output in both ears',
};
