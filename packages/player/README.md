# @fxstudio/player

A4's client test player (ADR-027). `renderPlayerHtml(payload: PlayerPayload): string` returns one
self-contained `.html` file. A client double-clicks it and it opens in Chrome or Edge from disk (`file://`),
offline, with no install. It plays the payload's program on the same FXCore emulator the desktop app's
Simulator uses, with a virtual pedal (6 pots, 5 switches, tap, footswitch, 2 lights), built-in sounds, the
client's own audio file and live guitar from an audio interface.

```ts
import { renderPlayerHtml } from '@fxstudio/player';
const html = renderPlayerHtml(payload); // throws PlayerPayloadError (plain words) if it can't play
```

## How the page is built

The page is a **committed, generated** template: `src/template.generated.ts` (one string, about 86 KB).
Nothing is built at app or test time, so the desktop app (Vite dev and the Tauri release build), Node tests
and Playwright all import plain TypeScript.

Rebuild it after changing anything in `src/page/`, or when the emulator or audio host changes:

```sh
pnpm --filter @fxstudio/player build    # node scripts/build-template.mjs
```

`scripts/build-template.mjs` uses Vite (library mode, two bundles):

1. `src/page/worklet.ts`: `registerHostProcessor` from `@fxstudio/audio/register` with `createEmulator` from
   `@fxstudio/fxcore-core`, under the app's factory id `fxcore`. This is one ES module, kept as a string.
2. `src/page/main.ts`: the page script (plain DOM, no framework). It uses `createAudioEngine` and the
   live-input code from `@fxstudio/audio` (ADR-018) and `hexToImage` (the same function as
   `toolchain.fromHex`). It is one classic script; `virtual:player-worklet` is the string from step 1.
3. The script and `src/page/style.css` are inlined into `src/page/template.html`. The page gets a Content
   Security Policy: `default-src 'none'`, the script allowed only by its SHA-256, and `data:` for the worklet.

`renderPlayerHtml` fills two slots. The `<title>` is HTML-escaped. The payload goes in as JSON in
`<script type="application/json">`, with `<`, `>`, `&`, U+2028 and U+2029 written as `\u` escapes, so it
can't end the element. The page reads it with `JSON.parse` and shows every string with `textContent`.

The build is deterministic. The generated file records a SHA-256 of every source file whose code went into
the bundles. `test/render.test.ts` fails when any of them changes without a rebuild.

## Design notes

- **The worklet loads from a `data:` URL, not a Blob URL.** Chromium refuses an AudioWorklet module from a
  `blob:` URL on a `file://` page, because the page's origin is opaque (`blob:null/…`: "a dependency or
  cross-origin script failed to load"). A `data:` URL loads. This was checked in Playwright's Chromium.
- The listening stage (Headphones: stereo, left output in both ears, right output in both ears) is a
  splitter and a merger after the engine and its meters, as in `apps/desktop/src/audio/engine.ts`.
- Live input opens only after the client picks an interface. It is released on Stop.
- Switches listed in `payload.pressSwitches` (ADR-029: a toggle-mode Switch block reads them) are press
  buttons, down only while held (pointer, Space or Enter), like Tap, with a "Press" label. They start up.
  Only whole numbers 0..4 count (`src/page/press.ts`); a file without the field shows every switch as an
  on/off latch, as before.
- With `?test` in the address, the page exposes `window.__fxplayer` (what each ear hears, the controls, the
  sample rate) for `apps/desktop/e2e/player.spec.ts`. Without it, nothing is exposed.
- No network: the page fetches nothing. The policy sets `connect-src 'none'`, and tests check that the file
  contains no `http(s)://` address.

**UNVERIFIED:**

- Safari and Firefox. Chrome and Edge are the supported browsers, and the page says so. If AudioWorklet is
  missing, the page says so in plain words and disables Play.
- Whether Chrome on Windows or macOS asks for microphone permission differently on `file://` than the
  Linux Chromium the tests use.
