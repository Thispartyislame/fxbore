/*
 * Audio-thread glue, with no side effects: importing this module registers nothing. Call
 * `registerHostProcessor(...)` from your own AudioWorklet entry module (see README.md for the Vite recipe).
 *
 * Only the call touches AudioWorkletGlobalScope (`AudioWorkletProcessor`, `registerProcessor`, `sampleRate`),
 * so this module can also be imported in Node tests and on the main thread.
 */
import { EmulatorHost } from './host.ts';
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

/** Either a list of factories (matched by `id`) or a lookup function. */
export type EmulatorFactories =
  readonly EmulatorFactory[] | ((factoryId: string) => EmulatorFactory | undefined);

function lookup(factories: EmulatorFactories): (id: string) => EmulatorFactory | undefined {
  if (typeof factories === 'function') return factories;
  const list = [...factories];
  return (id) => list.find((f) => f.id === id);
}

/**
 * Register the host processor (an `EmulatorHost` around the emulator picked by `processorOptions.factoryId`)
 * in the current AudioWorkletGlobalScope. Call it exactly once per name in a worklet entry module; the
 * AudioWorklet spec throws `NotSupportedError` if a name is registered twice.
 *
 * @param name Processor name. Defaults to `PROCESSOR_NAME`, which is what `createAudioEngine` instantiates.
 */
export function registerHostProcessor(factories: EmulatorFactories, name: string = PROCESSOR_NAME): void {
  const find = lookup(factories);

  class HostProcessor extends AudioWorkletProcessor {
    private readonly host: EmulatorHost | null = null;

    constructor(options: { processorOptions: HostProcessorOptions }) {
      super();
      const { factoryId, reportHz, scopeFrames } = options.processorOptions;
      const factory = find(factoryId);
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
  registerProcessor(name, HostProcessor);
}
