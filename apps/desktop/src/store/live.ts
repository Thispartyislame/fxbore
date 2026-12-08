import { create } from 'zustand';
import type { AudioInputDevice, Meter } from '@fxstudio/contracts';
import {
  clampTrimDb,
  findRemembered,
  loadLiveSettings,
  saveLiveSettings,
  type LiveAppProblem,
  type LiveInputChoice,
  type LiveInputErrorCode,
  type LiveSettings,
} from '../lib/liveInput.ts';

export interface LiveError {
  code: LiveInputErrorCode | LiveAppProblem;
  /** The engine's own words (shown for 'unknown'). */
  detail?: string;
}

/**
 * Live guitar (ADR-018): what the user picked (remembered in localStorage) and what the engine reports while
 * it plays. Opening the device always needs a click ("▶ Play my pedal", or picking it while playing).
 */
export const useLive = create<{
  settings: LiveSettings;
  /** Devices from the last "Look again" (null = not listed yet this run). */
  devices: AudioInputDevice[] | null;
  listing: boolean;
  error: LiveError | null;
  /** Is the Live guitar panel open? */
  open: boolean;
  /** Bumped by "Look again" and by picking a device, so the same device is opened afresh (e.g. after unplugging). */
  attempt: number;
  /** Last input meter reading (pre-emulator, after the trim), while playing live. */
  meter: Meter | null;
  /** Clip light: latched on by any clipped reading, off only when clicked. */
  clipLatched: boolean;
  latency: { input: number | null; output: number | null } | null;
  /** The device delivers one channel (Input 2 and Both play that one channel). */
  monoDevice: boolean;
  setOpen(open: boolean): void;
  setDevice(deviceId: string, label: string): void;
  setInput(input: LiveInputChoice): void;
  setGainDb(db: number): void;
  setDevices(list: AudioInputDevice[]): void;
  onMeter(m: Meter): void;
  resetClip(): void;
}>()((set, get) => {
  const update = (patch: Partial<LiveSettings>) => {
    const settings = { ...get().settings, ...patch };
    saveLiveSettings(settings);
    set({ settings });
  };
  return {
    settings: typeof localStorage === 'undefined' ? loadLiveSettings(undefined) : loadLiveSettings(),
    devices: null,
    listing: false,
    error: null,
    open: false,
    attempt: 0,
    meter: null,
    clipLatched: false,
    latency: null,
    monoDevice: false,
    setOpen: (open) => set({ open }),
    setDevice(deviceId, label) {
      update({ deviceId, label });
      set((s) => ({ attempt: s.attempt + 1, error: null, clipLatched: false }));
    },
    setInput: (input) => update({ input }),
    setGainDb: (db) => update({ gainDb: clampTrimDb(db) }),
    setDevices(list) {
      // Keep the remembered device if it is connected (found by id, or by name if its id changed).
      const s = get().settings;
      const found = findRemembered(list, s);
      if (found && found !== s.deviceId) update({ deviceId: found });
      set({ devices: list });
    },
    onMeter(m) {
      set((s) => ({ meter: m, clipLatched: s.clipLatched || m.clipped }));
    },
    resetClip: () => set({ clipLatched: false }),
  };
});
