import type { AudioInputDevice, ControlState, ProgramImage } from '@fxstudio/contracts';
import {
  EmulatorHost,
  routeFor,
  type LiveInput,
  type LiveInputChoice,
  type AudioPlatform,
  type EmulatorFactory,
  type FromWorklet,
  type HostNode,
  type HostProcessorOptions,
  type ToWorklet,
} from '../src/index.ts';

export function image(name = 'test'): ProgramImage {
  return { imageVersion: 1, name, instructions: new Uint32Array(), presets: [], sections: [], digest: '' };
}

export function controls(over: Partial<ControlState> = {}): ControlState {
  return {
    pots: [0, 0, 0, 0, 0, 0],
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
    ...over,
  };
}

/**
 * Fake platform: the "worklet" is an EmulatorHost run synchronously; `render()` stands in for the audio
 * thread pulling render quanta. Messages are delivered synchronously in both directions.
 */
export class FakePlatform implements AudioPlatform {
  host: EmulatorHost | null = null;
  options: HostProcessorOptions | null = null;
  connected = false;
  resumed = 0;
  liveOpen: string | null = null;
  /** Every live stream opened so far, with whether it has been closed. */
  readonly streams: { deviceId: string; closed: boolean; input: LiveInputChoice; end: () => void }[] = [];
  /**
   * What the interface delivers, one array per device channel (length 1 = a mono device). The fake routes it
   * like dom.ts does (routeFor) before handing it to the host.
   */
  liveInput: Float32Array[] | null = null;
  /** Channel count the fake stream reports (null = unknown). Defaults to `liveInput.length`. */
  liveChannels: number | null | undefined = undefined;
  liveLatencySec: number | null = 0.01;
  /** createHostNode rejects with these, one per call, before it starts succeeding. */
  createErrors: Error[] = [];
  /** Hold createHostNode until `releaseCreate()` (to test calls that overlap one attempt). */
  holdCreate = false;
  private createReleasers: (() => void)[] = [];
  /** How many times createHostNode has been called. */
  createCalls = 0;
  /** The "worklet" swallows load requests and never replies (a stuck or dead processor). */
  dropLoads = false;
  /** When set, openLiveInput rejects with it (once). */
  openError: Error | null = null;
  /** Hold openLiveInput until `releaseOpen()` (to test overlapping setSource calls). */
  holdOpen = false;
  private releasers: (() => void)[] = [];
  devices: AudioInputDevice[] = [{ deviceId: 'dev1', label: 'Line In (Interface)' }];
  latency: { baseSec: number | null; outputSec: number | null } = { baseSec: 0.01, outputSec: 0.02 };
  decoded: Float32Array[] = [new Float32Array([0.25, -0.25, 0.5])];
  private listener: ((m: FromWorklet) => void) | null = null;
  readonly posted: ToWorklet[] = [];
  readonly outL: Float32Array[] = [];
  readonly outR: Float32Array[] = [];

  constructor(
    readonly sampleRate: number,
    private readonly factories: EmulatorFactory[],
  ) {}

  async createHostNode(opts: HostProcessorOptions): Promise<HostNode> {
    this.createCalls++;
    if (this.holdCreate) await new Promise<void>((r) => this.createReleasers.push(r));
    const err = this.createErrors.shift();
    if (err) throw err;
    this.options = opts;
    const factory = this.factories.find((f) => f.id === opts.factoryId);
    if (!factory) throw new Error(`no factory ${opts.factoryId}`);
    this.host = new EmulatorHost(factory.create(this.sampleRate), (m) => this.listener?.(m), opts);
    return {
      post: (msg) => {
        this.posted.push(msg);
        if (this.dropLoads && msg.type === 'load') return;
        this.host!.handle(msg);
      },
      onMessage: (cb) => {
        this.listener = cb;
      },
      connectOutput: () => void (this.connected = true),
      disconnectOutput: () => void (this.connected = false),
    };
  }

  async decode(): Promise<Float32Array[]> {
    return this.decoded.map((c) => c.slice());
  }

  async openLiveInput(deviceId: string, _node: HostNode, input: LiveInputChoice): Promise<LiveInput> {
    if (this.holdOpen) await new Promise<void>((r) => this.releasers.push(r));
    if (this.openError) {
      const e = this.openError;
      this.openError = null;
      throw e;
    }
    let endedCb: (() => void) | null = null;
    const stream = { deviceId, closed: false, input, end: () => endedCb?.() };
    this.streams.push(stream);
    this.liveOpen = deviceId;
    const channels = this.liveChannels === undefined ? (this.liveInput?.length ?? 2) : this.liveChannels;
    return {
      channels,
      label: this.devices.find((d) => d.deviceId === deviceId)?.label ?? '',
      setInput: (i) => void (stream.input = i),
      latencySec: () => this.liveLatencySec,
      onEnded: (cb) => void (endedCb = cb),
      close: () => {
        stream.closed = true;
        if (this.liveOpen === deviceId) this.liveOpen = null;
      },
    };
  }

  /** Deliver a message as if the worklet had posted it. */
  fromWorklet(msg: FromWorklet): void {
    this.listener?.(msg);
  }

  releaseCreate(): void {
    const r = this.createReleasers.splice(0);
    for (const f of r) f();
  }

  releaseOpen(): void {
    const r = this.releasers.splice(0);
    for (const f of r) f();
  }

  async listInputs() {
    return this.devices.map((d) => ({ ...d }));
  }

  outputLatency() {
    return { ...this.latency };
  }

  /** The two channels the host node receives, after the fake's Web Audio routing. */
  private routed(): [Float32Array | undefined, Float32Array | undefined] {
    const open = this.streams.filter((s) => !s.closed).at(-1);
    if (!this.liveInput || !open) return [undefined, undefined];
    const channels = this.liveChannels === undefined ? this.liveInput.length : this.liveChannels;
    const [l, r] = routeFor(open.input, channels);
    const zero = new Float32Array(this.liveInput[0]!.length);
    return [this.liveInput[l] ?? zero, this.liveInput[r] ?? zero];
  }

  async resume() {
    this.resumed++;
  }
  async suspend() {}

  /** Pull `blocks` render quanta of `frames` each; returns the concatenated output. */
  render(blocks: number, frames = 128): [Float32Array, Float32Array] {
    const l = new Float32Array(blocks * frames);
    const r = new Float32Array(blocks * frames);
    for (let b = 0; b < blocks; b++) {
      const ol = l.subarray(b * frames, (b + 1) * frames);
      const or = r.subarray(b * frames, (b + 1) * frames);
      const [il, ir] = this.routed();
      this.host!.process(
        il?.subarray(b * frames, (b + 1) * frames),
        ir?.subarray(b * frames, (b + 1) * frames),
        ol,
        or,
        frames,
      );
    }
    return [l, r];
  }
}
