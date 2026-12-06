/*
 * Main-thread Web Audio glue. This is the only file (with worklet-processor.ts on the audio-thread side) that
 * touches browser APIs; keep it thin. Nothing here runs at import time, so Node tests can import the package.
 */
import type { AudioEngine } from '@fxstudio/contracts';
import {
  createAudioEngineWithPlatform,
  type AudioPlatform,
  type HostNode,
  type LiveInput,
} from './engine.ts';
import {
  PROCESSOR_NAME,
  type EmulatorFactory,
  type FromWorklet,
  type HostProcessorOptions,
} from './protocol.ts';

export interface DomEngineOptions extends Omit<HostProcessorOptions, 'factoryId'> {
  /**
   * URL of the bundled worklet module. With Vite: `import url from '@fxstudio/audio/worklet?worker&url'`.
   * Defaults to the source file next to this one, which works under the Vite dev server only.
   */
  workletUrl?: string;
}

/** Host node that also exposes the underlying Web Audio node, so live input can be routed into it. */
interface DomHostNode extends HostNode {
  audioNode: AudioWorkletNode;
}

function createDomPlatform(ctx: AudioContext, workletUrl: string): AudioPlatform {
  let moduleLoaded: Promise<void> | null = null;
  return {
    get sampleRate() {
      return ctx.sampleRate;
    },

    async createHostNode(processorOptions: HostProcessorOptions): Promise<HostNode> {
      moduleLoaded ??= ctx.audioWorklet.addModule(workletUrl);
      await moduleLoaded;
      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      let connected = false;
      const host: DomHostNode = {
        audioNode: node,
        post: (msg, transfer = []) => node.port.postMessage(msg, transfer),
        onMessage: (cb) => {
          node.port.onmessage = (e: MessageEvent<FromWorklet>) => cb(e.data);
        },
        connectOutput: () => {
          if (!connected) node.connect(ctx.destination);
          connected = true;
        },
        disconnectOutput: () => {
          if (connected) node.disconnect(ctx.destination);
          connected = false;
        },
      };
      return host;
    },

    async decode(data: ArrayBuffer): Promise<Float32Array[]> {
      const buf = await ctx.decodeAudioData(data);
      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(buf.numberOfChannels, 2); c++)
        channels.push(buf.getChannelData(c).slice());
      return channels;
    },

    async openLiveInput(deviceId: string, hostNode: HostNode): Promise<LiveInput> {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          // A guitar DI must reach the emulator untouched.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const src = ctx.createMediaStreamSource(stream);
      src.connect((hostNode as DomHostNode).audioNode);
      return {
        close() {
          src.disconnect();
          for (const t of stream.getTracks()) t.stop();
        },
      };
    },

    resume: () => ctx.resume(),
    suspend: () => ctx.suspend(),
  };
}

/** Contract entry point (`@fxstudio/audio` → `createAudioEngine`). */
export function createAudioEngine(
  ctx: AudioContext,
  emulatorFactory: EmulatorFactory,
  opts: DomEngineOptions = {},
): AudioEngine {
  const { workletUrl, ...hostOpts } = opts;
  const url = workletUrl ?? new URL('./worklet-processor.ts', import.meta.url).href;
  return createAudioEngineWithPlatform(createDomPlatform(ctx, url), emulatorFactory, hostOpts);
}
