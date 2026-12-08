import type {
  AudioEngine,
  AudioInputDevice,
  AudioSource,
  ControlState,
  Meter,
  ProgramImage,
} from '@fxstudio/contracts';
import type {
  EmulatorFactory,
  FromWorklet,
  HostProcessorOptions,
  ToWorklet,
  WorkletSource,
} from './protocol.ts';
import { renderClip } from './clips.ts';
import { shareUntilFailure } from './retry.ts';
import { DEFAULT_LEVEL_DB, DEFAULT_SINE_HZ, type SignalParams } from './signals.ts';

/**
 * How long `load()` waits for the worklet's reply before giving up. Loading is one synchronous call in the
 * audio thread and normally answers in milliseconds; 15 s leaves room for a slow machine whose audio thread
 * is busy or still compiling the emulator, while still ending a wait on a worklet that will never answer.
 */
export const LOAD_TIMEOUT_MS = 15_000;

/** The node running `EmulatorHost` in the audio thread, as seen from the main thread. */
export interface HostNode {
  post(msg: ToWorklet, transfer?: Transferable[]): void;
  onMessage(cb: (msg: FromWorklet) => void): void;
  /** Connect the node's output to the speakers. */
  connectOutput(): void;
  disconnectOutput(): void;
}

/** Which interface input feeds the pedal: 1 or 2 to both of its inputs, or 'stereo' (1 → In L, 2 → In R). */
export type LiveInputChoice = 1 | 2 | 'stereo';

/** An open live input stream, routed into the host node. */
export interface LiveInput {
  /** Number of channels the device stream delivers (1 = mono), or null when the platform doesn't say. */
  readonly channels: number | null;
  /** The device's name as the operating system gives it ('' when unknown). */
  readonly label: string;
  /** Re-route without reopening the device. */
  setInput(input: LiveInputChoice): void;
  /** Input latency the platform reports for this stream, in seconds, or null when unknown. */
  latencySec(): number | null;
  /** Called once if the stream ends on its own (interface unplugged, permission revoked). */
  onEnded(cb: () => void): void;
  /** Disconnect and stop every track. Idempotent. */
  close(): void;
}

/** Why a live input could not be opened or listed. `message` is in plain words for the user. */
export type LiveInputErrorCode =
  /** The user (or the operating system's privacy setting) refused microphone access. */
  | 'permission-denied'
  /** The chosen interface isn't connected (or no input exists at all). */
  | 'not-found'
  /** The device exists but couldn't be started: usually another app holds it, or a driver problem. */
  | 'busy'
  /** This web view has no audio input support at all. */
  | 'unsupported'
  | 'unknown';

export class LiveInputError extends Error {
  constructor(
    readonly code: LiveInputErrorCode,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'LiveInputError';
  }
}

/** What the engine knows about the open live input (A4 extension of the contract, for the UI). */
export interface LiveInputInfo {
  deviceId: string;
  label: string;
  /** What was asked for. */
  input: LiveInputChoice;
  /** Channels the device delivers, or null when unknown. */
  channels: number | null;
  /**
   * True when the device delivers one channel, so input 2 / 'stereo' can't be honoured: the one channel feeds
   * both of the pedal's inputs instead.
   */
  monoDevice: boolean;
  gainDb: number;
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
  /**
   * Open an input device and route it into the host node's input. `deviceId` '' means the system default.
   * Rejects with `LiveInputError`.
   */
  openLiveInput(deviceId: string, node: HostNode, input: LiveInputChoice): Promise<LiveInput>;
  /** Audio inputs, asking for permission first if labels are hidden. Rejects with `LiveInputError`. */
  listInputs(): Promise<AudioInputDevice[]>;
  /** Output-side latency the platform reports, in seconds; null where it doesn't. */
  outputLatency(): { baseSec: number | null; outputSec: number | null };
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

/** Live input trim range accepted by `setSource` (anything outside is clamped). */
export const LIVE_GAIN_MIN_DB = -60;
export const LIVE_GAIN_MAX_DB = 24;

function clampGainDb(db: number | undefined): number {
  if (db === undefined || !Number.isFinite(db)) return 0;
  return Math.min(LIVE_GAIN_MAX_DB, Math.max(LIVE_GAIN_MIN_DB, db));
}

function toMs(sec: number | null | undefined): number | null {
  return typeof sec === 'number' && Number.isFinite(sec) && sec >= 0 ? Math.round(sec * 10000) / 10 : null;
}

/** The desktop engine: the contract plus A4's live-input extras. Every ADR-018 member is implemented. */
export interface LiveAudioEngine extends AudioEngine {
  listInputs(): Promise<AudioInputDevice[]>;
  onInputMeter(cb: (m: Meter) => void): () => void;
  latencyMs(): { input: number | null; output: number | null } | null;
  /** The open live input, or null when the source isn't live. */
  liveInputInfo(): LiveInputInfo | null;
  /** Fires when the live stream stops on its own (e.g. the interface was unplugged). Input is then silent. */
  onLiveInputLost(cb: () => void): () => void;
}

function testParams(src: Extract<AudioSource, { kind: 'test' }>): SignalParams {
  return { freqHz: src.freqHz ?? DEFAULT_SINE_HZ, levelDb: src.levelDb ?? DEFAULT_LEVEL_DB };
}

/** `AudioEngine` over an abstract platform. Use `createAudioEngine` (dom.ts) in the app. */
export function createAudioEngineWithPlatform(
  platform: AudioPlatform,
  factory: EmulatorFactory,
  opts: Omit<HostProcessorOptions, 'factoryId'> = {},
): LiveAudioEngine {
  const meters = new Emitter<Meter>();
  const inputMeters = new Emitter<Meter>();
  const liveLost = new Emitter<void>();
  const scopes = new Emitter<[Float32Array, Float32Array]>();
  const ledsOut = new Emitter<[boolean, boolean]>();
  const pendingLoads = new Map<
    number,
    { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  let nextLoadId = 1;
  /**
   * Set when the worklet posts an error with no request id: its processor could not start (e.g. no emulator
   * matches the factory id, register.ts), so it will never answer. Every pending and later load fails with it.
   */
  let workletFailed: Error | null = null;
  /** Settle one pending load (once): resolve, or reject with `err`. Unknown or already-settled ids are ignored. */
  const settleLoad = (id: number, err?: Error) => {
    const p = pendingLoads.get(id);
    if (!p) return;
    pendingLoads.delete(id);
    clearTimeout(p.timer);
    if (err) p.reject(err);
    else p.resolve();
  };
  let running = false;
  let live: { handle: LiveInput; info: LiveInputInfo } | null = null;
  /** setSource calls run one after another, so a fast device switch can't leave two streams open. */
  let sourceQueue: Promise<unknown> = Promise.resolve();
  // Made once and kept; a failed attempt is dropped so the next call tries again (retry.ts).
  const node = shareUntilFailure((): Promise<HostNode> =>
    platform.createHostNode({ ...opts, factoryId: factory.id }).then((n) => {
      n.onMessage((msg) => {
        switch (msg.type) {
          case 'meter':
            return meters.emit(msg.meter);
          case 'inputMeter':
            return inputMeters.emit(msg.meter);
          case 'scope':
            return scopes.emit([msg.l, msg.r]);
          case 'leds':
            return ledsOut.emit(msg.leds);
          case 'loaded':
            return settleLoad(msg.id);
          case 'error': {
            if (msg.id !== undefined) return settleLoad(msg.id, new Error(msg.message));
            workletFailed = new Error(
              `The simulator could not start, so the program was not loaded (${msg.message}).`,
            );
            for (const id of [...pendingLoads.keys()]) settleLoad(id, workletFailed);
            return;
          }
        }
      });
      return n;
    }),
  );

  const closeLive = () => {
    const old = live;
    live = null;
    old?.handle.close();
  };

  const openOrUpdateLive = async (
    n: HostNode,
    src: Extract<AudioSource, { kind: 'live' }>,
  ): Promise<void> => {
    const input: LiveInputChoice = src.input ?? 1;
    const gainDb = clampGainDb(src.gainDb);
    if (live && live.info.deviceId === src.deviceId) {
      // Same device: re-route and re-trim without reopening (no gap, no new permission prompt).
      live.handle.setInput(input);
      live.info = { ...live.info, input, gainDb };
    } else {
      closeLive();
      // Silence while the new device opens, so the old routing can't leak through.
      n.post({ type: 'source', source: { kind: 'test', signal: 'silence', params: {} } });
      const handle = await platform.openLiveInput(src.deviceId, n, input);
      const entry = {
        handle,
        info: {
          deviceId: src.deviceId,
          label: handle.label,
          input,
          channels: handle.channels,
          monoDevice: handle.channels === 1,
          gainDb,
        },
      };
      live = entry;
      handle.onEnded(() => {
        if (live === entry) liveLost.emit();
      });
    }
    n.post({ type: 'inputGain', gain: Math.pow(10, gainDb / 20) });
  };

  const setSourceNow = async (src: AudioSource): Promise<void> => {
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
        try {
          await openOrUpdateLive(n, src);
        } catch (e) {
          closeLive();
          n.post({ type: 'source', source: { kind: 'test', signal: 'silence', params: {} } });
          throw e;
        }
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
  };

  return {
    get running() {
      return running;
    },

    async load(image: ProgramImage) {
      const n = await node();
      if (workletFailed) throw workletFailed;
      const id = nextLoadId++;
      const done = new Promise<void>((resolve, reject) => {
        // A worklet that never answers must not hang the app; a reply after this is ignored.
        const timer = setTimeout(
          () =>
            settleLoad(
              id,
              new Error(
                `The simulator did not answer within ${LOAD_TIMEOUT_MS / 1000} seconds, so the program may not be loaded. Try again.`,
              ),
            ),
          LOAD_TIMEOUT_MS,
        );
        pendingLoads.set(id, { resolve, reject, timer });
      });
      n.post({ type: 'load', id, image });
      await done;
    },

    setSource(src: AudioSource) {
      const run = sourceQueue.then(() => setSourceNow(src));
      sourceQueue = run.catch(() => undefined);
      return run;
    },
    setControls(c: ControlState) {
      // Fire and forget: if the node could not be made, the next awaited call (start, load) reports it.
      node().then(
        (n) => n.post({ type: 'controls', controls: c }),
        () => undefined,
      );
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
      node().then(
        (n) => n.post({ type: 'monitor', mode }),
        () => undefined,
      );
    },

    onMeter: (cb) => meters.on(cb),
    onInputMeter: (cb) => inputMeters.on(cb),
    onLiveInputLost: (cb) => liveLost.on(() => cb()),

    listInputs: () => platform.listInputs(),

    liveInputInfo: () => (live ? { ...live.info } : null),

    latencyMs() {
      const { baseSec, outputSec } = platform.outputLatency();
      // Output: the context's own processing latency plus the OS/device output latency, when both are known.
      const output = baseSec === null && outputSec === null ? null : toMs((baseSec ?? 0) + (outputSec ?? 0));
      const input = live ? toMs(live.handle.latencySec()) : null;
      return input === null && output === null ? null : { input, output };
    },
    onScope: (cb) => scopes.on(([l, r]) => cb(l, r)),
    onUserOutputs: (cb) => ledsOut.on(cb),
  };
}
