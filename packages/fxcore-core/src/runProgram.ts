/**
 * `runProgram`: render audio through an assembled program on the emulator, for tests (brief §5 gate 5:
 * "every block ships with an emulated audio assertion") and offline rendering.
 *
 * Pure: every call starts from a freshly loaded program (cleared delay memory, presets loaded, LFOs at
 * phase 0), so the same arguments always give the same samples. It allocates only the returned arrays
 * (plus one zero array when an input channel is missing); rendering itself allocates nothing per block.
 *
 * Example (A2's block tests):
 *   const { image } = toolchain.assemble(text);
 *   const [l] = runProgram(image, [sine1k], { pots: [1, 0, 0, 0, 0, 0], ...rest }, 48000);
 *   expect(rmsDb(l.subarray(4800))).toBeLessThan(-20);
 */
import type { ControlState, ProgramImage } from '@fxstudio/contracts';
import { FxCoreEmulator } from './emulator.ts';

/** A control change that takes effect at frame `at` (before that frame's program pass). */
export interface ControlChange {
  at: number;
  controls: ControlState;
}

export interface RunProgramOptions {
  /** Default 48000. LFO and ramp rates are per sample, so this only labels the run (DS_V1 p.13). */
  sampleRate?: number;
}

/** `[OUT0, OUT1]`. */
export type RunProgramResult = [left: Float32Array, right: Float32Array];

export const DEFAULT_CONTROLS: Readonly<ControlState> = Object.freeze({
  pots: [0, 0, 0, 0, 0, 0],
  switches: [false, false, false, false, false],
  tap: false,
  enabled: true,
}) as Readonly<ControlState>;

/**
 * Run `image` for `frames` samples. `input[0]` feeds IN0 (left) and `input[1]` IN1 (right); a missing
 * channel, or samples past an input's end, read as silence. Returns `[OUT0, OUT1]` as floats in -1..1.
 *
 * `controls` is either one `ControlState` for the whole run or a list of changes, each applied from its
 * `at` frame on (sorted by `at`; before the first change the controls are `DEFAULT_CONTROLS`: knobs at 0,
 * switches up, effect enabled). `frames` defaults to the longest input.
 *
 * Throws `EmulatorUnsupportedError` if the program uses an instruction the emulator refuses (PITCH).
 */
export function runProgram(
  image: ProgramImage,
  input: readonly Float32Array[],
  controls?: ControlState | readonly ControlChange[],
  frames?: number,
  opts: RunProgramOptions = {},
): RunProgramResult {
  const n = frames ?? Math.max(0, ...input.map((a) => a.length));
  if (!Number.isInteger(n) || n < 0)
    throw new RangeError(`runProgram: frames must be a whole number >= 0, got ${n}`);
  const e = new FxCoreEmulator(opts.sampleRate ?? 48000);
  const changes: readonly ControlChange[] =
    controls === undefined
      ? []
      : Array.isArray(controls)
        ? controls
        : [{ at: 0, controls: controls as ControlState }];
  for (let i = 1; i < changes.length; i++)
    if ((changes[i] as ControlChange).at < (changes[i - 1] as ControlChange).at)
      throw new RangeError('runProgram: control changes must be sorted by `at`');
  e.setControls(DEFAULT_CONTROLS as ControlState);
  e.load(image); // load() resets, keeping the controls set above
  const zero = input[0] && input[1] ? undefined : new Float32Array(0);
  const inL = input[0] ?? (zero as Float32Array);
  const inR = input[1] ?? (zero as Float32Array);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  let f = 0;
  for (const c of changes) {
    const at = Math.min(n, Math.max(0, Math.floor(c.at)));
    if (at > f) {
      e.processRange(inL, inR, outL, outR, f, at);
      f = at;
    }
    e.setControls(c.controls);
  }
  e.processRange(inL, inR, outL, outR, f, n);
  return [outL, outR];
}
