import type { ControlState, Emulator, Meter, ProgramImage, TestSignal } from '@fxstudio/contracts';
import type { SignalParams } from './signals.ts';

/**
 * How the worklet builds its emulator. Functions can't cross into the AudioWorklet realm, so the factory is
 * identified by `id` and the worklet entry module registers the matching `create` (see worklet-processor.ts).
 */
export interface EmulatorFactory {
  id: string;
  create(sampleRate: number): Emulator;
}

/** Name the host processor is registered under in the AudioWorkletGlobalScope. */
export const PROCESSOR_NAME = 'fxstudio-host';

/** What the worklet plays into the emulator. */
export type WorkletSource =
  | { kind: 'test'; signal: TestSignal; params: SignalParams }
  /** Decoded file, looped. One array per channel (mono files are duplicated). */
  | { kind: 'buffer'; channels: Float32Array[] }
  /** The node's own audio input (live interface). */
  | { kind: 'input' };

export type ToWorklet =
  | { type: 'load'; id: number; image: ProgramImage }
  | { type: 'source'; source: WorkletSource }
  | { type: 'controls'; controls: ControlState }
  | { type: 'monitor'; mode: 'wet' | 'dry' }
  | { type: 'run'; running: boolean }
  /** Live input trim (ADR-018): linear gain applied to the `input` source before the emulator. */
  | { type: 'inputGain'; gain: number };

export type FromWorklet =
  | { type: 'loaded'; id: number }
  | { type: 'error'; id?: number; message: string }
  | { type: 'meter'; meter: Meter }
  /** Live input level after the trim, before the emulator (ADR-018). Sent only while the source is `input`. */
  | { type: 'inputMeter'; meter: Meter }
  | { type: 'scope'; l: Float32Array; r: Float32Array }
  | { type: 'leds'; leds: [boolean, boolean] };

export interface HostProcessorOptions {
  factoryId: string;
  /** Meter + scope messages per second. Default 30. */
  reportHz?: number;
  /** Frames per scope message. Default 1024. */
  scopeFrames?: number;
}
