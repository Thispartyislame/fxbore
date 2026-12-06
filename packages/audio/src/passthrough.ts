import type { ControlState, Emulator, ProgramImage } from '@fxstudio/contracts';

/**
 * Stand-in for A1's emulator: copies input to output and toggles user output 0 on each tap press (rising
 * edge). Lets the audio path, meters and LED plumbing be built before the real emulator exists.
 */
export class PassthroughEmulator implements Emulator {
  private leds: [boolean, boolean] = [false, false];
  private lastTap = false;
  private loadedName: string | null = null;

  constructor(readonly sampleRate: number) {}

  load(image: ProgramImage): void {
    this.loadedName = image.name;
    this.reset();
  }

  get programName(): string | null {
    return this.loadedName;
  }

  reset(): void {
    this.leds = [false, false];
    this.lastTap = false;
  }

  setControls(c: ControlState): void {
    if (c.tap && !this.lastTap) this.leds = [!this.leds[0], this.leds[1]];
    this.lastTap = c.tap;
  }

  process(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
  ): void {
    for (let i = 0; i < frames; i++) {
      outL[i] = inL[i]!;
      outR[i] = inR[i]!;
    }
  }

  userOutputs(): [boolean, boolean] {
    return this.leds;
  }
}
