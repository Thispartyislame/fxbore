/**
 * The "Real pedal" panel's logic (brief §4.5), on A4's Sandbox backend. No React here, so tests drive it with
 * an in-memory pedal drive.
 *
 * Safety rules this store keeps:
 *  - Nothing is written without an explicit user action: `scan` and `selectDevice` only read.
 *  - Audition (run from the pedal's working memory) is one click; it never changes a saved slot.
 *  - Flash is two steps: `requestFlash` only opens a confirmation (no write); `confirmFlash` writes the slot
 *    file. `cancelFlash` writes nothing.
 *  - A slot file is removed only with the user's answer about the light (`answerFlash`).
 *  - After every write the steps say to unplug and replug the pedal (pedalSteps.ts).
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ProgramImage, Slot } from '@fxstudio/contracts';
import type {
  FlashOutcome,
  SandboxDeviceInfo,
  SandboxDriveState,
  SandboxGuide,
  SandboxMscBackend,
} from '../services.ts';
import { slotFileName } from '../services.ts';
import { explainPedalError, type PedalProblem } from './pedalErrors.ts';
import { AUDITION_GUIDE, flashDoneGuide, flashGuide, STOP_GUIDE } from './pedalSteps.ts';

export type PedalBusy = 'scan' | 'audition' | 'stop' | 'flash' | 'answer' | null;

/** The guide on screen and what it is about. */
export type PedalGuide =
  | { kind: 'audition' | 'stop' | 'flash-done'; guide: SandboxGuide }
  /** A slot file was written: show the steps and ask what the light did. */
  | { kind: 'flash-pending'; guide: SandboxGuide; slot: Slot };

export interface PedalState {
  /** Inside the desktop app (can reach USB drives). In a browser the panel only explains and offers a download. */
  desktop: boolean;
  /** `scan` has run at least once. */
  scanned: boolean;
  devices: SandboxDeviceInfo[];
  deviceId: string | null;
  /** What the pedal will do at its next start, read from its drive (null until read). */
  drive: SandboxDriveState | null;
  slot: Slot;
  busy: PedalBusy;
  /** The Flash confirmation is open for this slot (nothing written yet). */
  confirming: Slot | null;
  guide: PedalGuide | null;
  problem: PedalProblem | null;

  scan(): Promise<void>;
  selectDevice(id: string | null): Promise<void>;
  setSlot(slot: Slot): void;
  audition(img: ProgramImage | null): Promise<void>;
  stop(): Promise<void>;
  requestFlash(): void;
  cancelFlash(): void;
  confirmFlash(img: ProgramImage | null): Promise<void>;
  answerFlash(slot: Slot, outcome: FlashOutcome): Promise<void>;
  dismissProblem(): void;
}

export type PedalStore = StoreApi<PedalState>;

const NO_PROGRAM: PedalProblem = {
  code: 'APP_NO_PROGRAM',
  title: 'Nothing to send yet',
  message: "This patch can't be turned into a chip program yet, so there is nothing to send to the pedal.",
  next: 'Fix the problems listed in the Code tab first.',
};

const NO_DEVICE: PedalProblem = {
  code: 'APP_NO_DEVICE',
  title: 'No pedal picked',
  message: 'Pick your pedal first.',
  next: "Plug the pedal into the computer with a USB cable, press 'Look for pedals' and pick it.",
};

export function createPedalStore(backend: SandboxMscBackend, opts: { desktop: boolean }): PedalStore {
  const store = createStore<PedalState>()((set, get) => {
    const device = () => get().devices.find((d) => d.id === get().deviceId) ?? null;

    /** Run one action at a time; any error becomes a plain-language problem. */
    const run = async (busy: Exclude<PedalBusy, null>, fn: () => Promise<void>, fileName?: string) => {
      if (get().busy) return;
      set({ busy, problem: null });
      try {
        await fn();
      } catch (e) {
        set({ problem: explainPedalError(e, fileName) });
      } finally {
        set({ busy: null });
      }
    };

    /** Re-read the drive (best effort: a failure here leaves the last state and reports nothing new). */
    const refreshDrive = async () => {
      const d = device();
      if (!d) return set({ drive: null });
      try {
        set({ drive: await backend.driveState(d) });
      } catch {
        // The action's own result (or error) is what matters; the drive is read again next time.
      }
    };

    return {
      desktop: opts.desktop,
      scanned: false,
      devices: [],
      deviceId: null,
      drive: null,
      slot: 0,
      busy: null,
      confirming: null,
      guide: null,
      problem: null,

      scan: () =>
        run('scan', async () => {
          const devices = await backend.detect();
          const keep = devices.some((d) => d.id === get().deviceId) ? get().deviceId : null;
          // One pedal: pick it. Several: the user picks (never guess which drive to write to).
          const deviceId = keep ?? (devices.length === 1 ? devices[0]!.id : null);
          set({ devices, scanned: true, deviceId });
          await refreshDrive();
        }),

      async selectDevice(id) {
        set({ deviceId: id, drive: null, confirming: null, problem: null });
        await refreshDrive();
      },

      setSlot(slot) {
        set({ slot, confirming: null });
      },

      audition: (img) =>
        run('audition', async () => {
          const d = device();
          if (!d) return set({ problem: NO_DEVICE });
          if (!img) return set({ problem: NO_PROGRAM });
          await backend.audition(d, img);
          set({ guide: { kind: 'audition', guide: AUDITION_GUIDE } });
          await refreshDrive();
        }),

      stop: () =>
        run('stop', async () => {
          const d = device();
          if (!d) return set({ problem: NO_DEVICE });
          await backend.stop(d);
          set({ guide: { kind: 'stop', guide: STOP_GUIDE } });
          await refreshDrive();
        }),

      requestFlash() {
        if (get().busy) return;
        if (!device()) return set({ problem: NO_DEVICE });
        set({ confirming: get().slot, problem: null });
      },

      cancelFlash() {
        set({ confirming: null });
      },

      confirmFlash: (img) => {
        const slot = get().confirming;
        if (slot === null) return Promise.resolve();
        return run(
          'flash',
          async () => {
            set({ confirming: null });
            const d = device();
            if (!d) return set({ problem: NO_DEVICE });
            if (!img) return set({ problem: NO_PROGRAM });
            const r = await backend.startFlash(d, slot, img);
            set({ guide: { kind: 'flash-pending', guide: flashGuide(slot, r.auditionLoaded), slot } });
            await refreshDrive();
          },
          slotFileName(slot),
        );
      },

      answerFlash: (slot, outcome) =>
        run(
          'answer',
          async () => {
            const d = device();
            if (!d) return set({ problem: NO_DEVICE });
            await backend.finishFlash(d, slot, outcome);
            set({ guide: { kind: 'flash-done', guide: flashDoneGuide(slot, outcome) } });
            await refreshDrive();
          },
          slotFileName(slot),
        ),

      dismissProblem() {
        set({ problem: null });
      },
    };
  });
  return store;
}
