import type { ControlState, ProgramImage } from '@fxstudio/contracts';
import {
  EmulatorHost,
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
  liveInput: [Float32Array, Float32Array] | null = null;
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
    this.options = opts;
    const factory = this.factories.find((f) => f.id === opts.factoryId);
    if (!factory) throw new Error(`no factory ${opts.factoryId}`);
    this.host = new EmulatorHost(factory.create(this.sampleRate), (m) => this.listener?.(m), opts);
    return {
      post: (msg) => {
        this.posted.push(msg);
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

  async openLiveInput(deviceId: string) {
    this.liveOpen = deviceId;
    return { close: () => void (this.liveOpen = null) };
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
      this.host!.process(this.liveInput?.[0], this.liveInput?.[1], ol, or, frames);
    }
    return [l, r];
  }
}
