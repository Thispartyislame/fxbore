/*
 * Main-thread Web Audio glue. This is the only file (with worklet-processor.ts on the audio-thread side) that
 * touches browser APIs; keep it thin. Nothing here runs at import time, so Node tests can import the package.
 */
import type { AudioInputDevice } from '@fxstudio/contracts';
import {
  LiveInputError,
  createAudioEngineWithPlatform,
  type AudioPlatform,
  type HostNode,
  type LiveAudioEngine,
  type LiveInput,
  type LiveInputChoice,
} from './engine.ts';
import {
  PROCESSOR_NAME,
  type EmulatorFactory,
  type FromWorklet,
  type HostProcessorOptions,
} from './protocol.ts';
import { shareUntilFailure } from './retry.ts';
import { routeLiveInput, type LiveRouting, type RoutingContext } from './routing.ts';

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

/** The constraints a guitar DI needs: no voice processing, both channels if the device has them. */
export function liveConstraints(deviceId: string): MediaTrackConstraints {
  return {
    deviceId: deviceId ? { exact: deviceId } : undefined,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    // Ask for two channels so input 2 is reachable; a mono device still opens (ideal, not exact).
    channelCount: { ideal: 2 },
  };
}

function mediaDevices(): MediaDevices {
  const md = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (!md?.getUserMedia || !md.enumerateDevices)
    throw new LiveInputError(
      'unsupported',
      'This window cannot use audio inputs (no access to audio devices).',
    );
  return md;
}

/** Map getUserMedia's DOMException names to our codes, in plain words. */
export function toLiveInputError(e: unknown): LiveInputError {
  if (e instanceof LiveInputError) return e;
  const name = (e as { name?: string } | null)?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new LiveInputError(
        'permission-denied',
        'FXCore Studio is not allowed to use audio inputs. Allow microphone access for it in your system settings, then try again.',
        e,
      );
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new LiveInputError(
        'not-found',
        'That audio interface was not found. Check that it is plugged in, then pick it again.',
        e,
      );
    case 'NotReadableError':
    case 'AbortError':
      return new LiveInputError(
        'busy',
        'The audio interface could not be started. Close other apps that use it, or unplug it and plug it back in.',
        e,
      );
    default:
      return new LiveInputError(
        'unknown',
        `The audio input could not be opened (${e instanceof Error ? e.message : String(e)}).`,
        e,
      );
  }
}

/**
 * Audio inputs with labels. Until the page has been granted audio input once, browsers hide the labels (and
 * Chromium also hides the ids, listing one placeholder entry with deviceId ''). So when every label is empty
 * we ask for access once (this is what shows the permission prompt), stop that stream at once, and list again.
 */
export async function listAudioInputs(media: MediaDevices): Promise<AudioInputDevice[]> {
  const inputs = async () => (await media.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  let list = await inputs();
  if (list.length === 0 || list.every((d) => d.label === '')) {
    try {
      const s = await media.getUserMedia({ audio: true });
      for (const t of s.getTracks()) t.stop();
    } catch (e) {
      throw toLiveInputError(e);
    }
    list = await inputs();
  }
  return list.map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

/** The parts of AudioContext `openLiveStream` needs (a fake one in tests). */
export interface LiveStreamContext extends RoutingContext {
  readonly state: AudioContextState;
  createMediaStreamSource(stream: MediaStream): AudioNode;
}

/** Stop every track of a stream; one failing stop must not keep the others running. */
function stopTracks(stream: MediaStream): void {
  let tracks: MediaStreamTrack[] = [];
  try {
    tracks = stream.getTracks();
  } catch {
    return;
  }
  for (const t of tracks) {
    try {
      t.stop();
    } catch {
      // Keep stopping the rest.
    }
  }
}

/** Run a clean-up step; a throw there must not stop the steps after it (the tracks must still be stopped). */
function quietly(step: () => void): void {
  try {
    step();
  } catch {
    // Ignored on purpose: the original error is the one the caller needs.
  }
}

/**
 * Open an input device and route it into `destination`. Rejects with `LiveInputError`.
 *
 * Once getUserMedia has returned a stream, any later failure disconnects what was wired and stops all the
 * stream's tracks before rethrowing. Otherwise the operating system keeps the interface captured and every
 * retry opens one more stream. Known trigger: Firefox's createMediaStreamSource throws NotSupportedError when
 * the context's sample rate differs from the device's. Whether WebKit (the macOS web view) throws there too is
 * UNVERIFIED.
 */
export async function openLiveStream(
  media: Pick<MediaDevices, 'getUserMedia'>,
  ctx: LiveStreamContext,
  destination: AudioNode,
  deviceId: string,
  input: LiveInputChoice,
): Promise<LiveInput> {
  let stream: MediaStream;
  try {
    stream = await media.getUserMedia({ audio: liveConstraints(deviceId) });
  } catch (e) {
    throw toLiveInputError(e);
  }
  let track: MediaStreamTrack | undefined;
  let src: AudioNode | null = null;
  let routing: LiveRouting | null = null;
  let closed = false;
  let ended: (() => void) | null = null;
  const onTrackEnded = () => {
    if (!closed) ended?.();
  };
  try {
    // The context may have been closed while the permission prompt or the device open was pending. Nothing
    // would ever close this stream then, so let it go now rather than route it into a dead graph.
    if (ctx.state === 'closed')
      throw new LiveInputError('unknown', 'The audio engine was shut down while the input was opening.');
    track = stream.getAudioTracks()[0];
    src = ctx.createMediaStreamSource(stream);
    routing = routeLiveInput(ctx, src, destination, track?.getSettings().channelCount);
    routing.setInput(input);
    track?.addEventListener('ended', onTrackEnded);
  } catch (e) {
    closed = true;
    const [t, r, s] = [track, routing, src];
    quietly(() => t?.removeEventListener('ended', onTrackEnded));
    quietly(() => r?.disconnect());
    // Also covers a throw inside routeLiveInput after the source was wired to its splitter.
    quietly(() => s?.disconnect());
    stopTracks(stream);
    throw toLiveInputError(e);
  }
  const r = routing;
  return {
    channels: r.channels,
    label: track?.label ?? '',
    setInput: (i) => r.setInput(i),
    latencySec() {
      // `latency` is a MediaTrackSettings member in Chromium (WebView2); other engines may omit it.
      const l = (track?.getSettings() as { latency?: number } | undefined)?.latency;
      return typeof l === 'number' ? l : null;
    },
    onEnded(cb) {
      ended = cb;
    },
    close() {
      if (closed) return;
      closed = true;
      track?.removeEventListener('ended', onTrackEnded);
      r.disconnect();
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

function createDomPlatform(ctx: AudioContext, workletUrl: string): AudioPlatform {
  // Loaded once per context and kept; a failed load is dropped so the next attempt loads again (retry.ts).
  const loadModule = shareUntilFailure(() => ctx.audioWorklet.addModule(workletUrl));
  return {
    get sampleRate() {
      return ctx.sampleRate;
    },

    async createHostNode(processorOptions: HostProcessorOptions): Promise<HostNode> {
      await loadModule();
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

    openLiveInput: (deviceId: string, hostNode: HostNode, input: LiveInputChoice): Promise<LiveInput> =>
      openLiveStream(mediaDevices(), ctx, (hostNode as DomHostNode).audioNode, deviceId, input),

    listInputs: () => listAudioInputs(mediaDevices()),

    outputLatency() {
      const c = ctx as AudioContext & { outputLatency?: number };
      const base = typeof c.baseLatency === 'number' ? c.baseLatency : null;
      // outputLatency only means something while the context runs (Chromium reports 0 before that).
      const out = c.state === 'running' && typeof c.outputLatency === 'number' ? c.outputLatency : null;
      return { baseSec: base, outputSec: out };
    },

    resume: () => ctx.resume(),
    suspend: () => ctx.suspend(),
  };
}

/** Contract entry point (`@fxstudio/audio` → `createAudioEngine`). Returns the contract plus A4's extras. */
export function createAudioEngine(
  ctx: AudioContext,
  emulatorFactory: EmulatorFactory,
  opts: DomEngineOptions = {},
): LiveAudioEngine {
  const { workletUrl, ...hostOpts } = opts;
  const url = workletUrl ?? new URL('./worklet-processor.ts', import.meta.url).href;
  return createAudioEngineWithPlatform(createDomPlatform(ctx, url), emulatorFactory, hostOpts);
}
