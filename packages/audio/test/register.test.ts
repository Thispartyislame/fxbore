import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PASSTHROUGH_FACTORY, PROCESSOR_NAME, type EmulatorFactory } from '../src/index.ts';
import { controls, image } from './fakes.ts';

/**
 * Stand-in for the AudioWorkletGlobalScope: the three globals `register.ts` touches. Each test installs them
 * fresh, then imports the module under test, so "registers nothing on import" is observable.
 */
interface FakePort {
  posted: unknown[];
  postMessage(msg: unknown): void;
  onmessage: ((e: { data: unknown }) => void) | null;
}
type ProcessorCtor = new (o: { processorOptions: { factoryId: string } }) => {
  port: FakePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};

const g = globalThis as Record<string, unknown>;
let registered: Map<string, ProcessorCtor>;

beforeEach(() => {
  vi.resetModules();
  registered = new Map();
  g.sampleRate = 48000;
  g.AudioWorkletProcessor = class {
    readonly port: FakePort = {
      posted: [],
      postMessage(msg) {
        this.posted.push(msg);
      },
      onmessage: null,
    };
  };
  g.registerProcessor = (name: string, ctor: ProcessorCtor) => {
    if (registered.has(name)) throw new Error(`NotSupportedError: ${name} already registered`);
    registered.set(name, ctor);
  };
});

afterEach(() => {
  delete g.sampleRate;
  delete g.AudioWorkletProcessor;
  delete g.registerProcessor;
});

function run(ctor: ProcessorCtor, factoryId: string) {
  const p = new ctor({ processorOptions: { factoryId } });
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const inL = new Float32Array(128).fill(0.5);
  const inR = new Float32Array(128).fill(-0.25);
  return { p, outL, outR, inL, inR };
}

describe('registerHostProcessor', () => {
  it('registers nothing when its module is imported', async () => {
    await import('../src/register.ts');
    await import('../src/index.ts');
    expect(registered.size).toBe(0);
  });

  it('registers under PROCESSOR_NAME by default and runs the matching factory', async () => {
    const { registerHostProcessor } = await import('../src/register.ts');
    registerHostProcessor([PASSTHROUGH_FACTORY]);
    const ctor = registered.get(PROCESSOR_NAME)!;
    expect(ctor).toBeDefined();
    const { p, outL, outR, inL, inR } = run(ctor, 'passthrough');
    p.port.onmessage!({ data: { type: 'source', source: { kind: 'input' } } });
    p.port.onmessage!({ data: { type: 'run', running: true } });
    expect(p.process([[inL, inR]], [[outL, outR]])).toBe(true);
    expect(outL[5]).toBe(0.5);
    expect(outR[5]).toBe(-0.25);
  });

  it('accepts a lookup function and a custom name', async () => {
    const { registerHostProcessor } = await import('../src/register.ts');
    const seen: string[] = [];
    const created: number[] = [];
    const custom: EmulatorFactory = {
      id: 'x',
      create: (sr) => {
        created.push(sr);
        return PASSTHROUGH_FACTORY.create(sr);
      },
    };
    registerHostProcessor((id) => {
      seen.push(id);
      return id === 'x' ? custom : undefined;
    }, 'my-host');
    expect([...registered.keys()]).toEqual(['my-host']);
    const ctor = registered.get('my-host')!;
    const { p } = run(ctor, 'x');
    expect(seen).toEqual(['x']);
    expect(created).toEqual([48000]);
    p.port.onmessage!({ data: { type: 'load', id: 7, image: image() } });
    expect(p.port.posted).toContainEqual({ type: 'loaded', id: 7 });
    p.port.onmessage!({ data: { type: 'controls', controls: controls({ tap: true }) } });
    expect(p.port.posted).toContainEqual({ type: 'leds', leds: [true, false] });
  });

  it('reports an unknown factory id instead of throwing, and outputs nothing', async () => {
    const { registerHostProcessor } = await import('../src/register.ts');
    registerHostProcessor([PASSTHROUGH_FACTORY]);
    const { p, outL, outR, inL, inR } = run(registered.get(PROCESSOR_NAME)!, 'nope');
    expect(p.port.posted).toEqual([{ type: 'error', message: 'No emulator registered as "nope"' }]);
    expect(p.process([[inL, inR]], [[outL, outR]])).toBe(true);
    expect(outL.every((v) => v === 0)).toBe(true);
  });

  it('keeps the old side-effect entry working (passthrough under PROCESSOR_NAME)', async () => {
    await import('../src/worklet-processor.ts');
    expect([...registered.keys()]).toEqual([PROCESSOR_NAME]);
    const { p } = run(registered.get(PROCESSOR_NAME)!, 'passthrough');
    expect(p.port.posted).toEqual([]);
  });
});
