import type { AudioEngine, AudioSource, ControlState, Meter, ProgramImage } from '@fxstudio/contracts';
import type {
  EmulatorFactory,
  FromWorklet,
  HostProcessorOptions,
  ToWorklet,
  WorkletSource,
} from './protocol.ts';
import { renderClip } from './clips.ts';
import { DEFAULT_LEVEL_DB, DEFAULT_SINE_HZ, type SignalParams } from './signals.ts';

/** The node running `EmulatorHost` in the audio thread, as seen from the main thread. */
export interface HostNode {
  post(msg: ToWorklet, transfer?: Transferable[]): void;
  onMessage(cb: (msg: FromWorklet) => void): void;
  /** Connect the node's output to the speakers. */
  connectOutput(): void;
  disconnectOutput(): void;
}

export interface LiveInput {
  close(): void;
}

/**
 * Everything the engine needs from the browser. `dom.ts` implements it over Web Audio; tests use a fake that
 * runs `EmulatorHost` directly.
 */
export interface AudioPlatform {
  readonly sampleRate: number;
  createHostNode(opts: HostProcessorOptions): Promise<HostNode>;
  /** Decode an audio file into per-channel sample arrays at `sampleRate`. */
  decode(data: ArrayBuffer): Promise<Float32Array[]>;
  /** Open an input device and route it into the host node's input. */
  openLiveInput(deviceId: string, node: HostNode): Promise<LiveInput>;
  resume(): Promise<void>;
  suspend(): Promise<void>;
}

type Listener<T> = (v: T) => void;

class Emitter<T> {
  private readonly cbs = new Set<Listener<T>>();
  on(cb: Listener<T>): () => void {
    this.cbs.add(cb);
    return () => void this.cbs.delete(cb);
  }
  emit(v: T): void {
    for (const cb of this.cbs) cb(v);
  }
}

function testParams(src: Extract<AudioSource, { kind: 'test' }>): SignalParams {
  return { freqHz: src.freqHz ?? DEFAULT_SINE_HZ, levelDb: src.levelDb ?? DEFAULT_LEVEL_DB };
}

/** `AudioEngine` over an abstract platform. Use `createAudioEngine` (dom.ts) in the app. */
export function createAudioEngineWithPlatform(
  platform: AudioPlatform,
  factory: EmulatorFactory,
  opts: Omit<HostProcessorOptions, 'factoryId'> = {},
): AudioEngine {
  const meters = new Emitter<Meter>();
  const scopes = new Emitter<[Float32Array, Float32Array]>();
  const ledsOut = new Emitter<[boolean, boolean]>();
  const pendingLoads = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  let nextLoadId = 1;
  let running = false;
  let live: LiveInput | null = null;
  let nodePromise: Promise<HostNode> | null = null;

  const node = (): Promise<HostNode> => {
    nodePromise ??= platform.createHostNode({ ...opts, factoryId: factory.id }).then((n) => {
      n.onMessage((msg) => {
        switch (msg.type) {
          case 'meter':
            return meters.emit(msg.meter);
          case 'scope':
            return scopes.emit([msg.l, msg.r]);
          case 'leds':
            return ledsOut.emit(msg.leds);
          case 'loaded':
          case 'error': {
            const p = msg.id === undefined ? undefined : pendingLoads.get(msg.id);
            if (!p) return;
            pendingLoads.delete(msg.id!);
            if (msg.type === 'loaded') p.resolve();
            else p.reject(new Error(msg.message));
            return;
          }
        }
      });
      return n;
    });
    return nodePromise;
  };

  const closeLive = () => {
    live?.close();
    live = null;
  };

  return {
    get running() {
      return running;
    },

    async load(image: ProgramImage) {
      const n = await node();
      const id = nextLoadId++;
      const done = new Promise<void>((resolve, reject) => pendingLoads.set(id, { resolve, reject }));
      n.post({ type: 'load', id, image });
      await done;
    },

    async setSource(src: AudioSource) {
      const n = await node();
      let source: WorkletSource;
      switch (src.kind) {
        case 'test':
          source = { kind: 'test', signal: src.signal, params: testParams(src) };
          break;
        case 'file': {
          // decodeAudioData detaches its argument, so hand it a copy and keep the caller's buffer intact.
          const channels = await platform.decode(src.data.slice(0));
          source = { kind: 'buffer', channels };
          break;
        }
        case 'live':
          closeLive();
          live = await platform.openLiveInput(src.deviceId, n);
          source = { kind: 'input' };
          break;
        case 'clip':
          // Synthesized on the main thread at the context's rate (clips.ts); throws for an unknown id.
          source = { kind: 'buffer', channels: renderClip(src.id, platform.sampleRate) };
          break;
        case 'looper':
          throw new Error(`Audio source "${src.kind}" is not available yet.`);
      }
      if (src.kind !== 'live') closeLive();
      n.post(
        { type: 'source', source },
        source.kind === 'buffer' ? source.channels.map((c) => c.buffer as ArrayBuffer) : [],
      );
    },

    setControls(c: ControlState) {
      void node().then((n) => n.post({ type: 'controls', controls: c }));
    },

    async start() {
      const n = await node();
      await platform.resume();
      n.connectOutput();
      n.post({ type: 'run', running: true });
      running = true;
    },

    async stop() {
      const n = await node();
      n.post({ type: 'run', running: false });
      n.disconnectOutput();
      running = false;
    },

    setMonitor(mode: 'wet' | 'dry') {
      void node().then((n) => n.post({ type: 'monitor', mode }));
    },

    onMeter: (cb) => meters.on(cb),
    onScope: (cb) => scopes.on(([l, r]) => cb(l, r)),
    onUserOutputs: (cb) => ledsOut.on(cb),
  };
}
