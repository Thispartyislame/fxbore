import type { ProgramImage } from './image.ts';

/** Physical control state, shared by the virtual pedal panel and the emulator. */
export interface ControlState {
  /** 0..1, six pots. */
  pots: [number, number, number, number, number, number];
  switches: [boolean, boolean, boolean, boolean, boolean];
  tap: boolean;
  /** true = effect engaged. */
  enabled: boolean;
}

/** Emulator (A1). Runs inside an AudioWorklet, so no allocation in process(). */
export interface Emulator {
  readonly sampleRate: number;
  load(image: ProgramImage): void;
  reset(): void;
  setControls(c: ControlState): void;
  /** Process `frames` stereo samples in place-free fashion. Values are float -1..1. */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void;
  userOutputs(): [boolean, boolean];
  /** Debug access for watch view / breakpoints (M4). */
  readRegister?(name: string): number;
  step?(): { pc: number };
}

/**
 * Emulators are constructed inside the AudioWorklet, where functions can't be passed in, so they are
 * registered and looked up by `id` (ADR-010).
 */
export interface EmulatorFactory {
  id: string;
  create(sampleRate: number): Emulator;
}

export type TestSignal = 'sine' | 'sweep' | 'impulse' | 'noise' | 'silence';

export type AudioSource =
  | { kind: 'test'; signal: TestSignal; freqHz?: number; levelDb?: number }
  | { kind: 'clip'; id: string } // built-in DI guitar loops
  | { kind: 'file'; name: string; data: ArrayBuffer }
  | { kind: 'live'; deviceId: string }
  | { kind: 'looper' };

export interface Meter {
  peakDb: [number, number];
  rmsDb: [number, number];
  clipped: boolean;
}

/** Audio host (A4). UI (A3) talks only to this. */
export interface AudioEngine {
  load(image: ProgramImage): Promise<void>;
  setSource(src: AudioSource): Promise<void>;
  setControls(c: ControlState): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Bypass the emulator entirely (A/B with dry). */
  setMonitor(mode: 'wet' | 'dry'): void;
  onMeter(cb: (m: Meter) => void): () => void;
  onScope(cb: (l: Float32Array, r: Float32Array) => void): () => void;
  onUserOutputs(cb: (leds: [boolean, boolean]) => void): () => void;
  readonly running: boolean;
}
