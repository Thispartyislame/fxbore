import { describe, expect, it } from 'vitest';
import type { Emulator } from '@fxstudio/contracts';
import {
  EmulatorHost,
  MAX_BLOCK,
  PASSTHROUGH_FACTORY,
  PassthroughEmulator,
  renderSignal,
  type FromWorklet,
} from '../src/index.ts';
import { controls, image } from './fakes.ts';

const SR = 48000;

function makeHost(emu: Emulator = new PassthroughEmulator(SR), opts = {}) {
  const msgs: FromWorklet[] = [];
  const host = new EmulatorHost(emu, (m) => msgs.push(m), opts);
  return { host, msgs };
}

function run(host: EmulatorHost, frames: number, inL?: Float32Array, inR?: Float32Array) {
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  host.process(inL, inR, l, r, frames);
  return [l, r] as const;
}

describe('PassthroughEmulator', () => {
  it('copies input to output', () => {
    const e = PASSTHROUGH_FACTORY.create(SR);
    expect(e.sampleRate).toBe(SR);
    const inL = new Float32Array([0.1, 0.2]);
    const inR = new Float32Array([-0.1, -0.2]);
    const outL = new Float32Array(2);
    const outR = new Float32Array(2);
    e.process(inL, inR, outL, outR, 2);
    expect([...outL]).toEqual([...inL]);
    expect([...outR]).toEqual([...inR]);
  });

  it('toggles LED 0 on each tap press (rising edge only)', () => {
    const e = new PassthroughEmulator(SR);
    e.setControls(controls({ tap: true }));
    expect(e.userOutputs()).toEqual([true, false]);
    e.setControls(controls({ tap: true })); // held: no change
    expect(e.userOutputs()).toEqual([true, false]);
    e.setControls(controls({ tap: false }));
    e.setControls(controls({ tap: true }));
    expect(e.userOutputs()).toEqual([false, false]);
    e.setControls(controls({ tap: false }));
    e.setControls(controls({ tap: true }));
    e.load(image('x'));
    expect(e.userOutputs()).toEqual([false, false]);
    expect(e.programName).toBe('x');
  });
});

describe('EmulatorHost', () => {
  it('outputs silence until running', () => {
    const { host } = makeHost();
    host.handle({ type: 'source', source: { kind: 'test', signal: 'sine', params: { levelDb: 0 } } });
    const [l] = run(host, 128);
    expect(l.every((v) => v === 0)).toBe(true);
    expect(host.isRunning).toBe(false);
  });

  it('plays a test signal through the emulator to both channels', () => {
    const { host } = makeHost();
    host.handle({ type: 'source', source: { kind: 'test', signal: 'sine', params: { freqHz: 1000 } } });
    host.handle({ type: 'run', running: true });
    const [l, r] = run(host, 256);
    expect([...l]).toEqual([...renderSignal('sine', SR, 256, { freqHz: 1000 })]);
    expect([...r]).toEqual([...l]);
  });

  it('dry monitor bypasses the emulator', () => {
    const inverting: Emulator = {
      ...new PassthroughEmulator(SR),
      sampleRate: SR,
      load() {},
      reset() {},
      setControls() {},
      userOutputs: () => [false, false],
      process(inL, inR, outL, outR, n) {
        for (let i = 0; i < n; i++) {
          outL[i] = -inL[i]!;
          outR[i] = -inR[i]!;
        }
      },
    };
    const { host } = makeHost(inverting);
    host.handle({ type: 'source', source: { kind: 'test', signal: 'impulse', params: { levelDb: 0 } } });
    host.handle({ type: 'run', running: true });
    expect(run(host, 4)[0][0]).toBe(-1);
    host.handle({ type: 'source', source: { kind: 'test', signal: 'impulse', params: { levelDb: 0 } } });
    host.handle({ type: 'monitor', mode: 'dry' });
    expect(run(host, 4)[0][0]).toBe(1);
  });

  it('loops a decoded buffer and duplicates mono', () => {
    const { host } = makeHost();
    host.handle({
      type: 'source',
      source: { kind: 'buffer', channels: [new Float32Array([1, 2, 3].map((x) => x / 4))] },
    });
    host.handle({ type: 'run', running: true });
    const [l, r] = run(host, 7);
    expect([...l]).toEqual([0.25, 0.5, 0.75, 0.25, 0.5, 0.75, 0.25]);
    expect([...r]).toEqual([...l]);
  });

  it('passes live input through, and silence when nothing is connected', () => {
    const { host } = makeHost();
    host.handle({ type: 'source', source: { kind: 'input' } });
    host.handle({ type: 'run', running: true });
    const inL = new Float32Array([0.5, 0.25]);
    expect([...run(host, 2, inL)[1]]).toEqual([0.5, 0.25]);
    expect([...run(host, 2, inL, new Float32Array([0.125, 0]))[1]]).toEqual([0.125, 0]);
    expect([...run(host, 2)[0]]).toEqual([0, 0]);
  });

  it('reports meter and scope at the configured rate', () => {
    const { host, msgs } = makeHost(undefined, { reportHz: SR / 100, scopeFrames: 8 });
    host.handle({
      type: 'source',
      source: { kind: 'test', signal: 'impulse', params: { levelDb: 0, impulsePeriodSec: 1 } },
    });
    host.handle({ type: 'run', running: true });
    run(host, 250);
    const meters = msgs.filter((m) => m.type === 'meter');
    const scopes = msgs.filter((m) => m.type === 'scope');
    expect(meters).toHaveLength(2);
    expect(scopes).toHaveLength(2);
    if (meters[0]?.type === 'meter') {
      expect(meters[0].meter.peakDb[0]).toBe(0);
      expect(meters[0].meter.clipped).toBe(true);
    }
    if (meters[1]?.type === 'meter') expect(meters[1].meter.peakDb[0]).toBe(-120);
    if (scopes[0]?.type === 'scope') expect(scopes[0].l).toHaveLength(8);
  });

  it('scope holds the most recent samples, oldest first', () => {
    const { host, msgs } = makeHost(undefined, { reportHz: SR / 10, scopeFrames: 4 });
    host.handle({
      type: 'source',
      source: {
        kind: 'buffer',
        channels: [new Float32Array([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9])],
      },
    });
    host.handle({ type: 'run', running: true });
    run(host, 10);
    const scope = msgs.find((m) => m.type === 'scope');
    if (scope?.type !== 'scope') throw new Error('no scope');
    expect([...scope.l].map((v) => Math.round(v * 10))).toEqual([6, 7, 8, 9]);
  });

  it('emits LED changes from controls', () => {
    const { host, msgs } = makeHost();
    host.handle({ type: 'controls', controls: controls({ tap: true }) });
    host.handle({ type: 'controls', controls: controls({ tap: false }) });
    expect(msgs).toEqual([{ type: 'leds', leds: [true, false] }]);
  });

  it('re-sends the lights on load and on start, even when they did not change (Stop -> Play)', () => {
    const { host, msgs } = makeHost();
    host.handle({ type: 'controls', controls: controls({ tap: true }) });
    host.handle({ type: 'run', running: true });
    run(host, 16);
    // The page clears its lights on Stop; the program still has Light 1 on.
    host.handle({ type: 'run', running: false });
    msgs.length = 0;
    host.handle({ type: 'run', running: true });
    run(host, 16);
    expect(msgs.filter((m) => m.type === 'leds')).toEqual([{ type: 'leds', leds: [true, false] }]);
    // A reload starts the program afresh: the lights it shows now are reported, and the next change too.
    msgs.length = 0;
    host.handle({ type: 'load', id: 1, image: image() });
    host.handle({ type: 'controls', controls: controls({ tap: false }) });
    host.handle({ type: 'controls', controls: controls({ tap: true }) });
    expect(msgs.filter((m) => m.type === 'leds')).toEqual([
      { type: 'leds', leds: [false, false] },
      { type: 'leds', leds: [true, false] },
    ]);
  });

  it('acknowledges loads, and reports load errors with the request id', () => {
    const failing = new PassthroughEmulator(SR);
    failing.load = () => {
      throw new Error('bad image');
    };
    const ok = makeHost();
    ok.host.handle({ type: 'load', id: 7, image: image() });
    expect(ok.msgs).toEqual([
      { type: 'loaded', id: 7 },
      { type: 'leds', leds: [false, false] },
    ]);
    const bad = makeHost(failing);
    bad.host.handle({ type: 'load', id: 8, image: image() });
    expect(bad.msgs).toEqual([{ type: 'error', id: 8, message: 'bad image' }]);
  });

  it('refuses blocks larger than MAX_BLOCK', () => {
    const { host } = makeHost();
    host.handle({ type: 'run', running: true });
    expect(() => run(host, MAX_BLOCK + 1)).toThrow(RangeError);
  });
});
