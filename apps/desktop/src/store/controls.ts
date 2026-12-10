import { create } from 'zustand';
import type { ControlState } from '@fxstudio/contracts';

export const initialControls = (): ControlState => ({
  pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  switches: [false, false, false, false, false],
  tap: false,
  enabled: true,
});

/**
 * The virtual pedal's controls: one `ControlState`, the same shape the chip's pins give the emulator. The
 * Simulator sends it to the audio engine; the A/B level match renders with it.
 */
export const useControls = create<{
  controls: ControlState;
  /** The user outputs (LEDs) the emulator last reported. */
  leds: [boolean, boolean];
  setPot(i: number, v: number): void;
  setSwitch(i: number, on: boolean): void;
  setTap(down: boolean): void;
  setEnabled(on: boolean): void;
  setLeds(l: [boolean, boolean]): void;
  /**
   * Put the pedal back as a new pedal comes out of the box: on, switches up, pots in the middle, tap up. Called
   * when a different patch, example pedal or lesson opens, so it doesn't play with the last patch's settings.
   */
  resetControls(): void;
}>()((set, get) => {
  const patch = (p: Partial<ControlState>) => set({ controls: { ...get().controls, ...p } });
  return {
    controls: initialControls(),
    leds: [false, false],
    setPot(i, v) {
      const pots = [...get().controls.pots] as ControlState['pots'];
      pots[i] = Math.min(1, Math.max(0, v));
      patch({ pots });
    },
    setSwitch(i, on) {
      const switches = [...get().controls.switches] as ControlState['switches'];
      switches[i] = on;
      patch({ switches });
    },
    setTap(tap) {
      if (get().controls.tap !== tap) patch({ tap });
    },
    setEnabled(enabled) {
      patch({ enabled });
    },
    resetControls() {
      set({ controls: initialControls() });
    },
    setLeds(leds) {
      const cur = get().leds;
      if (cur[0] !== leds[0] || cur[1] !== leds[1]) set({ leds: [leds[0], leds[1]] });
    },
  };
});
