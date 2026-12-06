/**
 * FAKE AudioEngine (A4's contract) and a fake assembler step, so the transport works before
 * @fxstudio/audio and @fxstudio/fxcore-core land. Makes no sound; emits plausible meter values.
 */
import type {
  AsmProgram,
  AudioEngine,
  AudioSource,
  ControlState,
  Meter,
  ProgramImage,
} from '@fxstudio/contracts';

export function fakeAssemble(asm: AsmProgram): ProgramImage {
  // FNV-1a over the text: NOT the real SHA-256 digest, just a stable fingerprint for the fake.
  let h = 0x811c9dc5;
  for (const l of asm.lines)
    for (let i = 0; i < l.text.length; i++) h = Math.imul(h ^ l.text.charCodeAt(i), 0x01000193) >>> 0;
  return {
    imageVersion: 1,
    name: asm.name,
    instructions: new Uint32Array(0),
    presets: [],
    sections: [],
    digest: h.toString(16).padStart(8, '0'),
  };
}

export interface FakeAudioEngine extends AudioEngine {
  /** Test/inspection helpers, not part of the contract. */
  readonly log: string[];
  readonly controls: ControlState | null;
}

export function createFakeAudioEngine(): FakeAudioEngine {
  let running = false;
  let controls: ControlState | null = null;
  let monitor: 'wet' | 'dry' = 'wet';
  let timer: ReturnType<typeof setInterval> | null = null;
  let phase = 0;
  const log: string[] = [];
  const meterCbs = new Set<(m: Meter) => void>();
  const ledCbs = new Set<(l: [boolean, boolean]) => void>();
  const scopeCbs = new Set<(l: Float32Array, r: Float32Array) => void>();

  const leds = (): [boolean, boolean] => [
    !!controls?.enabled && running,
    !!controls?.switches[0] || !!controls?.tap,
  ];
  const emitLeds = () => ledCbs.forEach((cb) => cb(leds()));

  const tick = () => {
    phase += 0.35;
    const level = monitor === 'dry' ? 0.5 : 0.3 + 0.6 * (controls?.pots[0] ?? 0.5);
    const db = 20 * Math.log10(Math.max(1e-4, level * (0.75 + 0.25 * Math.sin(phase))));
    meterCbs.forEach((cb) => cb({ peakDb: [db, db - 1], rmsDb: [db - 6, db - 7], clipped: db > -0.1 }));
  };

  const engine: FakeAudioEngine = {
    log,
    get controls() {
      return controls;
    },
    get running() {
      return running;
    },
    async load(image: ProgramImage) {
      log.push(`load ${image.digest}`);
    },
    async setSource(src: AudioSource) {
      log.push(`source ${src.kind === 'test' ? src.signal : src.kind}`);
    },
    setControls(c: ControlState) {
      controls = { ...c, pots: [...c.pots], switches: [...c.switches] };
      emitLeds();
    },
    async start() {
      running = true;
      log.push('start');
      timer ??= setInterval(tick, 80);
      emitLeds();
    },
    async stop() {
      running = false;
      log.push('stop');
      if (timer) clearInterval(timer);
      timer = null;
      meterCbs.forEach((cb) =>
        cb({ peakDb: [-Infinity, -Infinity], rmsDb: [-Infinity, -Infinity], clipped: false }),
      );
      emitLeds();
    },
    setMonitor(mode) {
      monitor = mode;
    },
    onMeter(cb) {
      meterCbs.add(cb);
      return () => meterCbs.delete(cb);
    },
    onScope(cb) {
      scopeCbs.add(cb);
      return () => scopeCbs.delete(cb);
    },
    onUserOutputs(cb) {
      ledCbs.add(cb);
      return () => ledCbs.delete(cb);
    },
  };
  return engine;
}
