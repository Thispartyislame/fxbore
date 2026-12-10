import type { Emulator } from '@fxstudio/contracts';
import { CLIP_THRESHOLD, MeterAccumulator } from './meter.ts';
import type { FromWorklet, ToWorklet, WorkletSource } from './protocol.ts';
import { createSignalGenerator, type SignalGenerator } from './signals.ts';

/** Largest block the host handles in one call. AudioWorklet render quanta are 128 frames. */
export const MAX_BLOCK = 1024;

/**
 * Everything the AudioWorklet does, minus the AudioWorklet: picks the source, runs the emulator, meters the
 * output, captures the scope and watches the LEDs. Pure and Node-testable; `worklet-processor.ts` is the thin
 * glue that feeds it render quanta.
 *
 * No allocation inside `process()` except the messages it emits (scope copies, a few times a second).
 */
export class EmulatorHost {
  private readonly srcL = new Float32Array(MAX_BLOCK);
  private readonly srcR = new Float32Array(MAX_BLOCK);
  private readonly wetL = new Float32Array(MAX_BLOCK);
  private readonly wetR = new Float32Array(MAX_BLOCK);
  private readonly meter = new MeterAccumulator();
  /** Live input after the trim (what the emulator gets). */
  private readonly inputMeter = new MeterAccumulator();
  /** The interface's own signal clipped before the trim (a trim can hide it in the trimmed level). */
  private inputRawClip = false;
  private inputGain = 1;
  private inputGainTarget = 1;
  private readonly scopeL: Float32Array;
  private readonly scopeR: Float32Array;
  private scopePos = 0;
  private readonly reportEvery: number;

  private source: WorkletSource = { kind: 'test', signal: 'silence', params: {} };
  private gen: SignalGenerator | null;
  private bufferPos = 0;
  private monitor: 'wet' | 'dry' = 'wet';
  private running = false;
  private leds: [boolean, boolean] = [false, false];

  constructor(
    private readonly emulator: Emulator,
    private readonly emit: (msg: FromWorklet, transfer?: Transferable[]) => void,
    opts: { reportHz?: number; scopeFrames?: number } = {},
  ) {
    this.reportEvery = Math.max(1, Math.round(emulator.sampleRate / (opts.reportHz ?? 30)));
    const scopeFrames = Math.max(1, opts.scopeFrames ?? 1024);
    this.scopeL = new Float32Array(scopeFrames);
    this.scopeR = new Float32Array(scopeFrames);
    this.gen = createSignalGenerator('silence', emulator.sampleRate);
  }

  get isRunning(): boolean {
    return this.running;
  }

  handle(msg: ToWorklet): void {
    switch (msg.type) {
      case 'load':
        try {
          this.emulator.load(msg.image);
          this.emit({ type: 'loaded', id: msg.id });
          // A fresh program: whatever the lights showed before, say what they show now, even if it is the same
          // as the last report (the page may have turned its lights off on Stop).
          this.checkLeds(true);
        } catch (e) {
          this.emit({ type: 'error', id: msg.id, message: e instanceof Error ? e.message : String(e) });
        }
        return;
      case 'source':
        this.source = msg.source;
        this.bufferPos = 0;
        this.inputMeter.reset();
        this.inputRawClip = false;
        this.gen =
          msg.source.kind === 'test'
            ? createSignalGenerator(msg.source.signal, this.emulator.sampleRate, msg.source.params)
            : null;
        return;
      case 'controls':
        this.emulator.setControls(msg.controls);
        this.checkLeds();
        return;
      case 'monitor':
        this.monitor = msg.mode;
        return;
      case 'run':
        this.running = msg.running;
        if (!msg.running) this.resetMeters();
        // Starting again: re-send the lights, since the page may have cleared them while stopped.
        else this.checkLeds(true);
        return;
      case 'inputGain':
        // Non-finite or negative gains would poison the emulator's input; treat them as unity.
        this.inputGainTarget = Number.isFinite(msg.gain) && msg.gain >= 0 ? msg.gain : 1;
        return;
    }
  }

  /**
   * Render `frames` stereo frames. `inL`/`inR` are the node's live input (may be empty when nothing is
   * connected). Writes silence while stopped.
   */
  process(
    inL: Float32Array | undefined,
    inR: Float32Array | undefined,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
  ): void {
    if (frames > MAX_BLOCK) throw new RangeError(`block of ${frames} frames exceeds ${MAX_BLOCK}`);
    if (!this.running) {
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }
    this.readSource(inL, inR, frames);
    this.emulator.process(this.srcL, this.srcR, this.wetL, this.wetR, frames);
    const l = this.monitor === 'wet' ? this.wetL : this.srcL;
    const r = this.monitor === 'wet' ? this.wetR : this.srcR;
    for (let i = 0; i < frames; i++) {
      outL[i] = l[i]!;
      outR[i] = r[i]!;
    }
    this.checkLeds();
    this.capture(outL, outR, frames);
  }

  private readSource(inL: Float32Array | undefined, inR: Float32Array | undefined, frames: number): void {
    const src = this.source;
    if (src.kind === 'test' && this.gen) {
      this.gen.fill(this.srcL, frames);
      this.srcR.set(this.srcL.subarray(0, frames));
    } else if (src.kind === 'buffer' && src.channels.length > 0 && src.channels[0]!.length > 0) {
      const cl = src.channels[0]!;
      const cr = src.channels[1] ?? cl;
      let pos = this.bufferPos;
      for (let i = 0; i < frames; i++) {
        this.srcL[i] = cl[pos]!;
        this.srcR[i] = cr[pos] ?? 0;
        if (++pos >= cl.length) pos = 0;
      }
      this.bufferPos = pos;
    } else if (src.kind === 'input' && inL && inL.length > 0) {
      const r = inR && inR.length > 0 ? inR : inL;
      // Linear ramp from the last gain to the target over this block, so moving the trim never clicks.
      const g0 = this.inputGain;
      const step = (this.inputGainTarget - g0) / frames;
      let rawClip = this.inputRawClip;
      for (let i = 0; i < frames; i++) {
        const a = inL[i] ?? 0;
        const b = r[i] ?? 0;
        if (a >= CLIP_THRESHOLD || a <= -CLIP_THRESHOLD || b >= CLIP_THRESHOLD || b <= -CLIP_THRESHOLD)
          rawClip = true;
        const g = g0 + step * (i + 1);
        this.srcL[i] = a * g;
        this.srcR[i] = b * g;
      }
      this.inputRawClip = rawClip;
      this.inputGain = this.inputGainTarget;
    } else if (src.kind === 'input') {
      // Live source chosen but no stream connected (yet): silence, and the input meter reads silence.
      this.srcL.fill(0, 0, frames);
      this.srcR.fill(0, 0, frames);
    } else {
      this.srcL.fill(0, 0, frames);
      this.srcR.fill(0, 0, frames);
    }
  }

  /** Report the lights when they changed since the last report, or always with `force`. */
  private checkLeds(force = false): void {
    const [a, b] = this.emulator.userOutputs();
    if (force || a !== this.leds[0] || b !== this.leds[1]) {
      this.leds = [a, b];
      this.emit({ type: 'leds', leds: [a, b] });
    }
  }

  private capture(outL: Float32Array, outR: Float32Array, frames: number): void {
    let done = 0;
    while (done < frames) {
      const room = this.reportEvery - this.meter.frames;
      const n = Math.min(room, frames - done);
      this.meter.add(outL, outR, n, done);
      if (this.source.kind === 'input') this.inputMeter.add(this.srcL, this.srcR, n, done);
      for (let i = 0; i < n; i++) {
        this.scopeL[this.scopePos] = outL[done + i]!;
        this.scopeR[this.scopePos] = outR[done + i]!;
        if (++this.scopePos >= this.scopeL.length) this.scopePos = 0;
      }
      done += n;
      if (this.meter.frames >= this.reportEvery) this.report();
    }
  }

  private resetMeters(): void {
    this.meter.reset();
    this.inputMeter.reset();
    this.inputRawClip = false;
  }

  private report(): void {
    this.emit({ type: 'meter', meter: this.meter.read() });
    if (this.source.kind === 'input') {
      const m = this.inputMeter.read();
      if (this.inputRawClip) m.clipped = true;
      this.emit({ type: 'inputMeter', meter: m });
    }
    this.resetMeters();
    // Scope: the most recent `scopeFrames` samples, oldest first.
    const len = this.scopeL.length;
    const l = new Float32Array(len);
    const r = new Float32Array(len);
    l.set(this.scopeL.subarray(this.scopePos));
    l.set(this.scopeL.subarray(0, this.scopePos), len - this.scopePos);
    r.set(this.scopeR.subarray(this.scopePos));
    r.set(this.scopeR.subarray(0, this.scopePos), len - this.scopePos);
    this.emit({ type: 'scope', l, r }, [l.buffer, r.buffer]);
  }
}
