# @fxstudio/audio

A4's simulator audio host: an AudioWorklet that runs an emulator (`EmulatorHost`), test signals,
meters, scope and LED reporting, behind the `AudioEngine` contract.

| Import                     | Side effects                                | Use from                        |
| -------------------------- | ------------------------------------------- | ------------------------------- |
| `@fxstudio/audio`          | none                                        | main thread, Node tests         |
| `@fxstudio/audio/register` | none (exports `registerHostProcessor` only) | your AudioWorklet entry module  |
| `@fxstudio/audio/worklet`  | **registers** `fxstudio-host` (passthrough) | `audioWorklet.addModule()` only |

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
