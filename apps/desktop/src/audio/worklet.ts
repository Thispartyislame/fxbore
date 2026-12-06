/*
 * AudioWorklet entry module for the simulator: A4's EmulatorHost running A1's real emulator.
 *
 * Why this file exists: `@fxstudio/audio/worklet` registers its processor (with only the passthrough
 * emulator) as a side effect of being imported, under the same processor name, so it can't be extended from
 * here. This is the same thin adapter with the FXCore emulator registered instead. A4 follow-up: export a
 * side-effect-free `registerHostProcessor(factories)` and this file shrinks to one call.
 */
import { EmulatorHost, PROCESSOR_NAME, type HostProcessorOptions, type ToWorklet } from '@fxstudio/audio';
import { FXCORE_EMULATOR_FACTORY } from './factory.ts';

// Minimal declarations for the AudioWorkletGlobalScope (not in TypeScript's DOM lib).
interface WorkletPort {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: { data: ToWorklet }) => void) | null;
}
declare const AudioWorkletProcessor: { new (): { readonly port: WorkletPort } };
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;

const FACTORIES = [FXCORE_EMULATOR_FACTORY];

class FxCoreHostProcessor extends AudioWorkletProcessor {
  private readonly host: EmulatorHost | null = null;

  constructor(options: { processorOptions: HostProcessorOptions }) {
    super();
    const { factoryId, reportHz, scopeFrames } = options.processorOptions;
    const factory = FACTORIES.find((f) => f.id === factoryId);
    if (!factory) {
      this.port.postMessage({ type: 'error', message: `No emulator registered as "${factoryId}"` });
      return;
    }
    const host = new EmulatorHost(factory.create(sampleRate), (m, t) => this.port.postMessage(m, t), {
      ...(reportHz ? { reportHz } : {}),
      ...(scopeFrames ? { scopeFrames } : {}),
    });
    this.host = host;
    this.port.onmessage = (e) => host.handle(e.data);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!this.host || !out || out.length === 0) return true;
    const outL = out[0]!;
    const outR = out[1] ?? outL;
    const input = inputs[0];
    this.host.process(input?.[0], input?.[1], outL, outR, outL.length);
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, FxCoreHostProcessor);
