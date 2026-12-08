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
  /**
   * A live audio interface input (ADR-018). `input` picks which of the interface's inputs carries the guitar:
   * 1 or 2 feed that one input to both of the pedal's inputs (like the Sandbox's mono switch); 'stereo' feeds
   * input 1 to In L and input 2 to In R. Default 1. `gainDb` trims the level before the emulator (default 0).
   */
  | { kind: 'live'; deviceId: string; input?: 1 | 2 | 'stereo'; gainDb?: number }
  | { kind: 'looper' };

export interface AudioInputDevice {
  deviceId: string;
  /** As the operating system names it, e.g. "Line In (Revelator IO 24)". */
  label: string;
}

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
  /** ADR-018: audio inputs the user can pick for a live source (labels may be empty until permission is given). */
  listInputs?(): Promise<AudioInputDevice[]>;
  /** ADR-018: level of the live input before the emulator, so the user can set their guitar level. */
  onInputMeter?(cb: (m: Meter) => void): () => void;
  /** ADR-018: measured latency in ms (what the platform reports), or null when unknown. */
  latencyMs?(): { input: number | null; output: number | null } | null;
  readonly running: boolean;
}
