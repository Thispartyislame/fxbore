/**
 * Browser-only: builds the simulator's AudioEngine (A4's host + A1's emulator). Loaded with a dynamic import
 * from services.ts so Node tests never evaluate the worklet URL import.
 */
import { createAudioEngine } from '@fxstudio/audio';
import workletUrl from './worklet.ts?worker&url';
import { FXCORE_EMULATOR_FACTORY } from './factory.ts';
import type { ListenMode, SimEngineHandle } from '../services.ts';

/**
 * An AudioContext whose `destination` is a gain stage in front of the speakers: the A/B level match turns the
 * louder side down here, after the emulator, so the program and its meters are untouched. A subclass (not a
 * proxy) so Web Audio still accepts it as a real context. The `AudioEngine` contract has no output gain yet
 * (asked of A4); this keeps the trim inside the app until it does.
 */
class TrimmedAudioContext extends AudioContext {
  readonly trim: GainNode;
  /** Listens to the LEFT channel after the trim: what really goes to the speakers (tests check the trim). */
  readonly tap: AnalyserNode;
  /** Headphone listening (stereo, or one side in both ears): after the trim and the meters, before the speakers. */
  private readonly split: ChannelSplitterNode;
  private readonly merge: ChannelMergerNode;
  /** What each ear hears after the listening choice [left ear, right ear]: for tests. */
  readonly ears: [AnalyserNode, AnalyserNode];
  constructor(opts: AudioContextOptions) {
    super(opts);
    this.trim = new GainNode(this, { gain: 1 });
    // trim -> splitter -> merger -> speakers; the merger's inputs pick which output channel feeds each ear.
    this.split = new ChannelSplitterNode(this, { numberOfOutputs: 2 });
    this.merge = new ChannelMergerNode(this, { numberOfInputs: 2 });
    this.trim.connect(this.split);
    this.merge.connect(super.destination);
    const ear = () =>
      new AnalyserNode(this, {
        fftSize: 8192,
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      });
    this.ears = [ear(), ear()];
    const earSplit = new ChannelSplitterNode(this, { numberOfOutputs: 2 });
    this.merge.connect(earSplit);
    earSplit.connect(this.ears[0], 0);
    earSplit.connect(this.ears[1], 1);
    this.setListen('stereo');
    // 'discrete' with one channel keeps the left channel as is (the default speaker mix would average L and R).
    this.tap = new AnalyserNode(this, {
      fftSize: 8192,
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    });
    this.trim.connect(this.tap);
  }
  /** Which of the pedal's outputs each ear hears. Changes only what you hear: the program and meters stay. */
  setListen(mode: ListenMode): void {
    this.split.disconnect();
    const [l, r] = mode === 'left' ? [0, 0] : mode === 'right' ? [1, 1] : [0, 1];
    this.split.connect(this.merge, l, 0);
    this.split.connect(this.merge, r, 1);
  }
  override get destination(): AudioDestinationNode {
    // Everything the engine connects "to the speakers" goes through the trim.
    return this.trim as unknown as AudioDestinationNode;
  }
}

/** Runs the context at the program's sample rate, so the emulator sees the rate the program was built for. */
export function createSimEngine(sampleRate: number): SimEngineHandle {
  const ctx = new TrimmedAudioContext({ latencyHint: 'interactive', sampleRate });
  const engine = createAudioEngine(ctx, FXCORE_EMULATOR_FACTORY, { workletUrl });
  let trimDb = 0;
  return {
    engine,
    sampleRate: ctx.sampleRate,
    get trimDb() {
      return trimDb;
    },
    setTrimDb(db: number) {
      trimDb = Number.isFinite(db) ? Math.min(0, db) : 0;
      // A short ramp so switching A/B never clicks.
      ctx.trim.gain.setTargetAtTime(10 ** (trimDb / 20), ctx.currentTime, 0.01);
    },
    setListen(mode: ListenMode) {
      ctx.setListen(mode);
    },
    earPeaksDb() {
      return ctx.ears.map((a) => {
        const buf = new Float32Array(a.fftSize);
        a.getFloatTimeDomainData(buf);
        let p = 0;
        for (const x of buf) p = Math.max(p, Math.abs(x));
        return p > 0 ? 20 * Math.log10(p) : -Infinity;
      }) as [number, number];
    },
    speakerPeakDb() {
      const buf = new Float32Array(ctx.tap.fftSize);
      ctx.tap.getFloatTimeDomainData(buf);
      let p = 0;
      for (const x of buf) p = Math.max(p, Math.abs(x));
      return p > 0 ? 20 * Math.log10(p) : -Infinity;
    },
    async close() {
      try {
        // Let go of a live interface input first: closing the context alone leaves its stream open. Always,
        // not only when one is open now: the engine queues this after a live open still waiting (e.g. on
        // the permission question), so that stream is closed too once it arrives.
        await engine.setSource({ kind: 'test', signal: 'silence' }).catch(() => undefined);
        await engine.stop();
      } finally {
        if (ctx.state !== 'closed') await ctx.close();
      }
    },
  };
}
