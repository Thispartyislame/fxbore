# @fxstudio/audio

A4's simulator audio host: an AudioWorklet that runs an emulator (`EmulatorHost`), test signals,
built-in clips, meters, scope and LED reporting, behind the `AudioEngine` contract.

| Import                     | Side effects                                | Use from                         |
| -------------------------- | ------------------------------------------- | -------------------------------- |
| `@fxstudio/audio`          | none                                        | main thread, Node tests          |
| `@fxstudio/audio/register` | none (exports `registerHostProcessor` only) | your AudioWorklet entry module   |
| `@fxstudio/audio/clips`    | none                                        | anywhere (pure sample synthesis) |
| `@fxstudio/audio/worklet`  | **registers** `fxstudio-host` (passthrough) | `audioWorklet.addModule()` only  |

## Running your own emulator in the worklet (Vite)

Functions can't be posted into the AudioWorklet, so emulators are registered by `id` inside the worklet's
own module (ADR-010). Write a one-call entry module:

```ts
// src/audio/worklet.ts: AudioWorklet entry, never imported by app code
import { registerHostProcessor } from '@fxstudio/audio/register';
import { MY_EMULATOR_FACTORY } from './factory.ts';

registerHostProcessor([MY_EMULATOR_FACTORY]);
// or a lookup: registerHostProcessor((id) => (id === 'mine' ? MY_EMULATOR_FACTORY : undefined));
```

Get its URL with Vite's `?worker&url` suffix, which bundles the module and its imports into one chunk (a
plain `?url` does not bundle TypeScript dependencies in a production build), and hand it to the engine:

```ts
import { createAudioEngine } from '@fxstudio/audio';
import workletUrl from './worklet.ts?worker&url';
import { MY_EMULATOR_FACTORY } from './factory.ts';

const engine = createAudioEngine(new AudioContext({ sampleRate: 48000 }), MY_EMULATOR_FACTORY, {
  workletUrl,
});
```

Rules:

- Call `registerHostProcessor` **once per processor name** per worklet module. The AudioWorklet spec throws
  `NotSupportedError` when a name is registered twice, so don't also load `@fxstudio/audio/worklet` into the
  same `AudioContext` (both use `PROCESSOR_NAME`). Pass a second argument to register under another name.
- The factory `id` given to `createAudioEngine` must be in the list registered in the worklet; otherwise the
  node posts `No emulator registered as "<id>"` and outputs silence.
- Load the module with a dynamic import on the main thread if Node tests import the file that holds the
  `?worker&url` import (Vitest cannot resolve it).

Verified with Vite 6 in Chromium, dev server and `vite build` + `vite preview`: an `OfflineAudioContext`
rendering a −12 dBFS sine through the FXCore emulator running `cpy_cs r0, in0 / multri r0, 0.5 /
cpy_sc out0, acc32` measured −18.02 dBFS on the left output.

## Built-in clips

`setSource({ kind: 'clip', id })` plays a built-in loop; lesson `play` steps use the same ids. We have no
licensed recordings, so every clip is **synthesized in code** (`src/clips.ts`: Karplus–Strong plucked strings,
a pitched-oscillator kick and noise hi-hats). No downloaded audio, no third-party samples.

| id              | Title           | Length | What it is                                          |
| --------------- | --------------- | ------ | --------------------------------------------------- |
| `guitar-riff`   | Guitar riff     | 4 s    | Clean single-note riff, E minor pentatonic, 120 BPM |
| `guitar-chords` | Strummed chords | 8 s    | Em, C, G, D, each strummed twice                    |
| `guitar-note`   | Single note     | 4 s    | One A3 note (220 Hz), then quiet: hear tails        |
| `bass-note`     | Bass note       | 4 s    | E1 (41.2 Hz), dark, fades over 3 s                  |
| `drum-beat`     | Drum beat       | 2 s    | Kick on 1 and 3, hi-hat eighths, 120 BPM            |

All clips are mono (played into both emulator inputs), loop seamlessly, peak at exactly −6.02 dBFS, and are
rendered at the engine's sample rate. `CLIPS` lists them with beginner titles and descriptions;
`renderClip(id, sampleRate)` returns the samples; unknown ids throw a message that lists the valid ones.

**Determinism.** The synthesis uses only + − × ÷ and integer xorshift noise with fixed seeds, never
`Math.sin/cos/exp/pow/random`, so every engine computes the same bits. `test/clips.test.ts` pins an FNV-1a
hash per clip at 44.1 and 48 kHz. `scripts/clips-engine-check.mjs <engine>` renders all clips under Node (V8:
Chromium, Windows WebView2) and another engine and compares; CI runs it with macOS's `jsc` (JavaScriptCore,
the WKWebView engine). Locally: `node packages/audio/scripts/clips-engine-check.mjs bun`.

The existing test signals (`sine`, `sweep`, `impulse`, `noise`, `silence`) stay on `{ kind: 'test' }`.

## Live guitar input (ADR-018)

`setSource({ kind: 'live', deviceId, input?, gainDb? })` plays an audio interface input through the emulator.

```
getUserMedia stream ─► ChannelSplitter(2) ─► ChannelMerger(2) ─► worklet: trim (gainDb) ─► input meter ─► emulator
```

- `input: 1 | 2` feeds that interface input to both of the pedal's inputs; `'stereo'` feeds input 1 to In L and
  input 2 to In R. Default 1. A **mono device stream** (track `channelCount` 1) always feeds its one channel to
  both: the splitter's discrete up-mix would otherwise make input 2 silence. `liveInputInfo().monoDevice` says so.
- `gainDb` is applied in the worklet with a one-block ramp (no clicks), clamped to −60..+24 dB. Calling
  `setSource` again with the **same** `deviceId` only re-routes and re-trims: the stream stays open, no gap,
  no new permission prompt. A different `deviceId` closes the old stream before opening the new one.
  Overlapping `setSource` calls run in order.
- Voice processing is off (`echoCancellation`, `noiseSuppression`, `autoGainControl` all `false`), two
  channels asked for as `ideal`.
- `onInputMeter(cb)`: peak/RMS of the trimmed input, before the emulator, at the meter rate, only while the
  source is live and the engine is running. `clipped` is also true when the interface's own signal reached
  −0.5 dBFS before the trim, so a negative trim can't hide clipping at the interface.
- `latencyMs()`: `output` = `AudioContext.baseLatency + outputLatency` (ms; `outputLatency` only while the
  context runs), `input` = the track's `getSettings().latency` where the engine reports it. `null` parts are
  unknown; the whole result is `null` when nothing is known.
- `listInputs()`: audio inputs from `enumerateDevices()`. Until the app has been allowed audio input once,
  browsers hide device labels (Chromium also hides the ids, listing one placeholder with `deviceId: ''`). So
  when every label is empty, `listInputs()` asks for access once (this shows the permission prompt where the
  platform has one), stops that stream at once and lists again. Call it from a user action (opening the
  picker), never at start-up.
- Errors are `LiveInputError` with `code`: `permission-denied`, `not-found`, `busy`, `unsupported`,
  `unknown`, and a plain-words `message`.
- `onLiveInputLost(cb)` fires when the stream ends on its own (interface unplugged); input is silent after.
