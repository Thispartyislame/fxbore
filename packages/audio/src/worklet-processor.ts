/*
 * AudioWorklet entry module (audio-thread side of the glue). Loaded with `audioWorklet.addModule()`, never
 * imported by app code. All logic lives in host.ts; this only adapts render quanta and the message port.
 *
 * Emulators are registered by factory id. When A1's emulator lands, add it to FACTORIES (or build another
 * entry module that calls `registerHostProcessor` with it).
 */
import { EmulatorHost } from './host.ts';
import { PASSTHROUGH_FACTORY } from './factories.ts';
import {
  PROCESSOR_NAME,
  type EmulatorFactory,
  type HostProcessorOptions,
  type ToWorklet,
} from './protocol.ts';

// Minimal declarations for the AudioWorkletGlobalScope (not in TypeScript's DOM lib).
interface WorkletPort {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: { data: ToWorklet }) => void) | null;
}
declare const AudioWorkletProcessor: { new (): { readonly port: WorkletPort } };
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;

const FACTORIES: EmulatorFactory[] = [PASSTHROUGH_FACTORY];

export function registerHostProcessor(factories: readonly EmulatorFactory[]): void {
  class HostProcessor extends AudioWorkletProcessor {
    private readonly host: EmulatorHost | null = null;

    constructor(options: { processorOptions: HostProcessorOptions }) {
      super();
      const { factoryId, reportHz, scopeFrames } = options.processorOptions;
      const factory = factories.find((f) => f.id === factoryId);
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
  registerProcessor(PROCESSOR_NAME, HostProcessor);
}

registerHostProcessor(FACTORIES);
