# Status

**Milestone:** M0 exit: our `.hex` runs on a real pedal; backend write on hardware pending a desktop build · M1/M2 in progress · agents run in parallel (Steve) · **Contracts:** v0.7.0 · **Updated:** 2026-12-07

## M0 exit check

| Exit criterion (brief §8)                                  | State                                                                                                                                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo + CI                                              | ✅ lint, format, typecheck, 413 Vitest, `cargo test`, 5 Playwright                                                                                               |
| A1 ISA table from the docs                                 | ✅ encodings from Instruction Set v1.2, checked by 69 probe programs                                                                                             |
| Assembler parity on 3+ official examples                   | ✅ 20/20 byte-identical + differential fuzz, 0 mismatches (local; CI skips, ADR-012)                                                                             |
| Sandbox backend writes a known-good `.hex` to `output.hex` | ✅ hex: our tremolo `output.hex` copied by hand runs on Steve's pedal (2026-12-07). ⚠️ the backend's own write not yet tried on hardware (needs a desktop build) |

## Done

- **A2 merged (ADR-021) + Awkward Teen Phase v2:** phaser Stages '8' and Speed range (Normal/Fast ×4), tremolo Shape Square (hard on/off), all bindable; fix: pot Speed on phaser/flanger ran 4× too fast. Recipe v2: Switch 3 4→8 stages, Switch 2 slow/fast, square tremolo at full depth on Switch 1. **Verified by the Orchestrator:** emulator hashes re-recorded, exactly `mod.phaser-bound`/`mod.flanger-bound` changed and `mod.phaser-stages-8`, `mod.phaser-range-fast`, `mod.tremolo-shape-square` added; official parity from an empty cache 1528/1528; the recipe's own program assembled by the official assembler is byte-identical to ours (120/1024 instructions, 13/16 core registers, 8 MREGs, 2 sine LFOs); recipe tests: Switch 1 off = phaser alone, on = silent 40–60% of the time and phaser level otherwise, Switches 2 and 3 change the sound, L = R; full check 1489 tests; Playwright 66 passed (9 screenshot tests skipped). Regenerated the u2 tremolo lesson patches (new `shape` param). Open: every 0–20 Hz block's pot Speed reads ~0.9% slow (+1 instruction each to fix); square edges click on held notes (soft-edge option later).
- **Recipe library + Awkward Teen Phase v1 (Steve's design) and A3 Example pedals:** `content/recipes/` (index.json + .fxstudio, generator `content/src/recipes.ts`, test `content/test/recipes.test.ts`). v1 uses today's blocks: phaser (Pot 1 speed, Pot 2 depth, Pot 5 feedback, Switch 3 stages 4/6) → tremolo (Pot 3 speed, Pot 4 depth) switched in by a Dry/Wet Mixer on Switch 1. Orchestrator-measured: Switch 1 off is the phaser alone within 1e-3; on with depth full dips > 30 dB; L = R; fits the chip. Home shows Example pedals with what each control does; Open makes a new unsaved patch through Save first?; the Simulator tab lists the controls. **Verified by the Orchestrator:** full check 1454 tests; Playwright 66 passed (9 screenshot tests skipped); screenshot reviewed; fixed "knobs" → "pots" in the Home note. Pending (A2): 8 stages, square tremolo, slow/fast range, then v2 of the patch.
- **A2 merged (Gain boosts on a pot, Steve; ADR-020):** bound `util.gain` Amount covers −60…+12 dB, straight in dB. Measured by A2 (−20 dBFS in, Pot 1 at 0/¼/½/¾/1): −60.000/−42.003/−24.005/−6.025/+11.972 dB; switch off −12 → −12.005, on +6 → +5.992; +12 dB on a full-scale input saturates without wrap-around. **Verified by the Orchestrator:** official parity from an empty cache 1500/1500 byte-identical; emulator hashes re-recorded, exactly the 16 predicted keys changed (all graphs with Gain's Amount bound), `util.gain-defaults` unchanged; full check 1447 tests; Playwright 64 passed (8 screenshot tests skipped). Orchestrator updated the u1-l4 text (top = +12 dB boost that can clip, five-sixths = as before, wiring makes it quieter because the pot starts in the middle), regenerated `u1-knob-wired.fxstudio` and its audio check (up +12 ± 0.5 dB, 5/6 at 0 ± 0.5 dB, down < −40 dB), and the desktop unit tests that expected Gain cut-only.
- **A3 merged (bind everything in the editor, ADR-019):** the pot/switch menu now offers every bindable setting, choices included. Pot on a choice lists its zones ("Turn Pot 2 to pick: first quarter Low-pass…"); switch on a choice picks the off and on options and says three-way needs a pot; boosts use `boundRange` (Shelf −15..12 dB, Drive 0..36, Makeup 0..24); Gain stays cut-only. **Verified by the Orchestrator:** full check 1442 tests; Playwright 64 passed (8 screenshot tests skipped); screenshot reviewed. Fixed the live-guitar flake (it failed twice, reading −19.05 for −20 while the meter was still falling): the level checks now wait for the meter to reach the target, then measure as before; 6/6 with 6 workers under parity load. Unverified: pot direction wording ("left third") assumes pot down = turned left.
- **A2 merged (every setting on a pot or switch, Steve; ADR-019):** every sound setting on every block can follow a pot or a switch, choices included (pot = N zones with hysteresis; switch = two options). Unbound programs byte-identical to before; per-block bound cost in `packages/blocks/BINDABILITY.md`. Control-block configuration and delay sizes stay fixed; `util.gain` on a control is still cut-only (−60…0 dB), open for Steve. **Verified by the Orchestrator:** official parity from an empty cache 1500/1500 byte-identical; emulator hashes re-recorded, exactly the 13 predicted `-bound` keys changed and 2 added (`dyn.envelope-bound`, `filter.dcblock-bound`), no default changed; full check 1428 tests; Playwright 60 passed (7 screenshot tests skipped); datasheet p.18–19 confirms one bit per switch. Measurements are A2's. **UI not done yet:** the app's binding menu still accepts numbers only and caps dB at 0 (A3 next).
- **A3 merged (live guitar, Steve):** pick **Live guitar** in "What goes in" next to ▶ Play my pedal. Panel: interface list + Look again, Input 1 / Input 2 / Both, trim −60..+24 dB, input meter with a −15..−9 dBFS target zone, clip light that holds, delay readout, headphones notice, Windows/Mac setup steps, plain-words errors for every `LiveInputError` code plus unplug. Choice remembered; nothing opens the interface before Play; Stop, clip switch, block preview and sample-rate change all release it. **Verified by the Orchestrator** on merged main: full check 1366 tests; Playwright 60 passed (7 screenshot tests skipped). A load flake in `live-guitar.spec.ts` was fixed later (see the bind-everything entry). Not tried on a real interface, WebView2 or WKWebView yet.
- **A2 merged (metal blocks, Steve):** Chainsaw Distortion (`dyn.chainsaw`) and Scooped Metal (`dyn.metal`), every setting on a pot; brand-name guard test. **Verified by the Orchestrator:** official parity from an empty cache 1340/1340 byte-identical; emulator hashes re-recorded, only the 4 new keys added; two heavy Mid-EQ tests given 60 s (they ran 4.5–4.8 s alone and timed out under load). Follow-ups: Level pot default range is coarse (suggest −40..−15 dB log); EQ gains are in % (a signed-dB unit needs an ADR).
- **A2 merged early (compressor on pots, Steve):** threshold, ratio, attack, release and makeup can all follow a pot; shared runtime-mapping helpers (`shared/bound.ts`); enum/bool params become param ports. Measured with −6 dB in: ratio pot 0/0.5/1 → −6.01/−18.66/−19.29 dB out; makeup pot 0/0.5/1 → +0/+11.99/+23.98 dB; attack/release within 2e-3 of the float model. **Verified by the Orchestrator:** official parity from an empty cache 1184/1184 byte-identical; emulator hashes re-recorded, only `dyn.compressor-bound` changed; full check 1303 tests; Playwright 53 passed. Cost ADR (gate 6) follows when the other blocks land.
- **A4 merged (live guitar input engine, ADR-018):** interface input 1 / 2 / stereo routing, trim, pre-emulator input meter (clip shown before the trim too), latency readout, device listing with the permission step, lost-device event, plain `LiveInputError` codes. Permissions: Tauri handler allows the microphone for the main window only, denies camera and screen capture, and a navigation guard keeps the webview on the app's own pages; macOS Info.plist usage text and the audio-input entitlement are checked in CI. Guide `docs/LIVE-GUITAR.md`. **Verified by the Orchestrator:** rerun of the headless live-input check through the real dev app passes every case (input 1 −6.00, input 2 −20.00, stereo, trim −6 dB, Gain −12 dB changes the output by −12.00 dB, streams closed on switch); full check 1297 tests; temporary workflow trigger removed. No UI yet (A3 next); not tried on the Revelator, WebView2 or WKWebView.
- **A3 merged (UI review fixes 1–5, Steve):** one primary "▶ Play my pedal" in the top bar (with source picker and meter); "Preview this block" is secondary with a "This block: On/Off" switch; "Whole pedal: On/Off" bypass; Learn mode hides minimap, Overview map, time badge, Code and Chip usage tabs (shown again when a lesson step needs them); fit-to-view never below 12 px block text at 1366×768 (measured 12.00 px); minimap 140×90; lesson card without filler, grey dashed disabled Next. Orchestrator rewrote 11 lesson sentences and the play hints in 8 lesson scripts to point at the new button. **Verified:** full check 1269 tests; Playwright 53 passed (6 screenshot specs skipped without SCREENSHOT; A3 ran them, 59/59); after-screenshots reviewed at 1366×768 dark and 1920×1040 light. Proposal pending: `LessonStep.task?`.
- **A3 + A2 + Orchestrator merged (Steve's feedback):** **Home screen** (main menu; Home button top left; continue lesson with progress, lessons by unit, new patch / empty canvas / open, recent patches kept locally, Learn mode, tour, welcome again; "Save first?" before anything replaces unsaved work; opens on launch for returning users, skippable). **Pot 1–6 naming** across app, blocks, diagnostics, lessons and glossary (ADR-017). **Verified by the Orchestrator:** full check 1267 tests; Playwright 47/47 incl. official assembler; screenshot-home reviewed. Not yet run in the Windows build.
- **A4 merged (first desktop test builds):** unsigned Windows x64 (NSIS per-user `.exe` + `.msi`) and macOS universal `.dmg` (ad-hoc signed), built by `.github/workflows/desktop-build.yml` (manual or branch trigger; no secrets). Run 47934036681 green with both artifacts. Linux release binary run under Xvfb: frontend loads under the real CSP, Simulator plays, native save works, and the real Tauri pedal commands detected, auditioned, stopped and flashed against a FAT image labelled SANDBOX-FX (detection used a mount-table shim, since the container has no vfat driver). Steve's guide: `docs/TEST-BUILD.md`. **Verified by the Orchestrator:** run and artifacts via the API; the lesson patches u2-tremolo, u1-gain and u2-delay exported through the app pipeline are byte-identical with the official assembler; screenshot reviewed; full check green. Not yet run on real Windows/macOS or through the app to the pedal.
- **A4 + A3 merged (replug as a standard step):** A4's Sandbox guides now make "unplug and plug back in" step 2 after every copy ("usually needed"); removing a slot file needs no replug (code.py 4.6: files are listed once in `main()` at line 1328, the `while True:` loop from 1357 never reads the drive). The Real pedal tab shows A4's guides unchanged and pins the green-light question at the top. Fixture README: replug is step 3. Orchestrator corrected the source wording (the programmer who gave Steve the pedal) and the flash case (an automatic restart would save the slot once more). Full check 1262 tests; Playwright 41/41; screenshot-pedal reviewed.
- **A2 merged (LED block + fixes):** new `output.led` block (SET USERn|31, IS p.38): follows a signal or blinks with the tap tempo, Light 1/2, invert; 12 emulated tests. Snapshot params now migrate with their blocks in `loadProject`. Shelf EQ rebuilt (ADR-016: worst plateau error 13.97 dB → 0.002 dB). Messages: block titles in sentences, bound-param wording for WIRE_INPUT_TAKEN. `control.switch` declared cost corrected (8 → 9, code unchanged). **Verified by the Orchestrator:** official-assembler parity rerun from an empty cache, 1068/1068 byte-identical; emulator hashes re-recorded, only the 3 shelf keys changed and 4 LED keys were added; Hear it now explains that the LED lights a light; full check 1259 tests.
- **A3 merged (Real pedal tab):** Audition (primary) / Stop / Flash to slot (secondary, with confirmation naming program, slot and device) on A4's Sandbox backend; replug shown as a standard step after every write ("usually needed"); green-light question decides slot-file removal; plain messages for all 11 backend/hex error codes (a test fails if A4 adds a code without one); browser build offers the `.hex` download instead. Native save dialogs with browser fallback. Stereo Hear it for ping-pong and pan (Playwright measured −12.24 vs −24.64 dBFS for pan −70%). **Verified by the Orchestrator:** full check 1221 tests; Playwright 41/41 including the official-assembler export test and screenshots; screenshot-pedal reviewed; Stop writes an empty `output.hex` (matches firmware 4.6). Not yet tried on a real pedal or in `tauri dev`.
- **A2 merged (M3 blocks):** 12 new blocks (shelf/tilt EQ, hard clip, asymmetric waveshaper, gate, compressor, multitap, ping-pong, comb, allpass, small reverb at 17% of delay memory, pan/phase); Hear-it demos use real clip ids; sample-rate tests at 32/44.1 kHz; fix: knob bindings over a range crossing zero (e.g. −100..+100%) read the middle at full. 428/428 variants accepted by the official assembler, byte-identical. Orchestrator re-recorded emulator hashes: only `mod.flanger-bound` changed (the fix), 29 added.
- **A3 merged (M3 editor):** universal binding menu (knob/switch/LFO/tap with range, curve, smoothing, reverse; ghost chips), virtual pedal panel (6 knobs, 5 switches, tap, bypass, 2 LEDs; no block lights them yet), snapshots + level-matched A/B (measured: −32.000 vs −32.002 dBFS after trim), 35-term glossary popovers, plain-language audit of 23 diagnostic codes, slider snap/reset, Playwright on a per-worktree port. Orchestrator reviewed `content/glossary.json` (one wording change: the simulator isn't yet proven identical to the chip), added a glossary test. Full check 1191 tests, Playwright 36 passed; screenshot-m3 reviewed.
- **A4 merged:** native save dialogs (`save_text_file`/`save_bytes_file`; the Tauri app compiles for the first time, with a self-made icon set); pedal writes limited to `output.hex` and `0.hex`–`F.hex` at the drive root (`code.py`/`boot.py` can't be touched); Sandbox backend with Audition / Stop / two-step Flash (`startFlash` → user confirms the green light → `finishFlash` removes the slot file), refusing new writes while another slot file is pending; CI actions on Node 24. Orchestrator: GitHub run 47695322856 7/7 green; full check 923 tests; `fsops` 22 Rust tests; LED claims re-read in `code.py` and the tremolo README corrected.
- **A2 merged:** knob/switch numbers are 1-based for users (`control.pot`/`control.switch` v2, with `migrate`); non-whole numbers refused before codegen; `IRInstance.title`; emulated audio assertions for every block via `runProgram`, which found 2 real bugs (log-taper pot always 0; SVF band-pass overflow at high resonance), both fixed; declared `cost` now enforced to match the generated code (12 blocks corrected); **6 new blocks** (DC blocker, Resonant Filter, vibrato, flanger, phaser, envelope follower). 242/242 block variants accepted by the official assembler and byte-identical. **Orchestrator integration:** regenerated lesson patches (pot v2, knob 1); updated A1's test graphs to keep reading the same chip controls, re-recorded the emulator regression hashes and confirmed the only changed one was the fixed log taper (15 added, none removed); updated two Playwright expectations for the new titled headings; u1-l2 target widened to ±3 dB, u2-l1 plays `guitar-chords`, lesson test now checks clip ids. Full check 903 tests; Playwright 28 passed.
- **A3 merged (M2 editor):** "Hear it" before/after demos on the real emulator (guitar riff by default), Export `.fxc`/`.hex` (Playwright: the official assembler turns the exported `.fxc` into a byte-identical `.hex`), "Learn why" links, zoom strip, AudioContext rebuilt on sample-rate change, playing audio counts as auditioned, lesson `play` actions switch the clip, and **a Playwright test completing every Unit 1–2 lesson through the real UI** (gate 8). Orchestrator: full check 743 tests; clean Playwright run 28 passed / 1 skipped (screenshot spec); screenshot-m2 reviewed.
- **A1 merged:** ADR-014 (`report.unknown = ['insclks']`, block titles in generated code), emulator now covers the 64-bit MAC group, LOG2/EXP2 and the all-pass pairs (BigInt reference tests; PITCH still refused), `runProgram` helper, cache-safe official-assembler tests, and the load-sensitive timeout is fixed. Orchestrator re-measured throughput: 29.7× real time (54-instruction pedal), 2.3× (1012 instructions) → ADR-015. Main: 721 tests, 9 Playwright.
- **A4 merged:** side-effect-free `registerHostProcessor`; 5 synthesized built-in clips (`guitar-riff`, `guitar-chords`, `guitar-note`, `bass-note`, `drum-beat`; peak −6.02 dBFS, bit-identical in V8 and JavaScriptCore); CI now runs check + `cargo test` on **Ubuntu, Windows and macOS** (Orchestrator confirmed on GitHub: run 47660625642, 7/7 jobs green); Sandbox drive detection on Windows and macOS (label `SANDBOX-FX`, cited from the firmware), tested on real FAT32 volumes in CI. Not tried on a pedal. Orchestrator added `.gitattributes` (LF everywhere) and a lesson test that plays the real `guitar-riff` through u1-l3: 0 samples at the ceiling at 0 dB, >100 at +9 dB.
- **Orchestrator: lessons u1-l2…u1-l4 and unit 2 written** and checked by `content/test/lessons.test.ts` (37 checks: steps, targets, goals, "show me" patches, and every promise measured on the emulator).
- **A3 merged: the editor runs on the real pipeline** (lower → compile → assemble → emulator in the AudioWorklet). Real code pane with block highlighting, real meters ("Time per sample: unknown"), plain-language compile errors, silence (not dry sound) when a patch can't run. 9 Playwright tests measure real audio levels (−12 dBFS sine through Gain; −12 dB setting → −24 dBFS; LFOs-full → silence). **Orchestrator re-ran all checks and measured the pot→gain patch in the emulator: settled −12.0 dBFS at knob max, −72.2 dBFS at min, matching the generated code** (A3's −40 dBFS was a reading taken mid-fade). Screenshot `apps/desktop/docs/screenshot-m1.png`. Main: 621 tests.
- **A1 merged `compile(ir)` + functional emulator.** Allocator (register reuse by live range, R15 kept free for CHR, spill to MREGs), presets, ADR-013 sub-symbols, beginner overflow messages, `ResourceReport.byNode`. A1's own check: 88/88 programs accepted by the official assembler, byte-identical. **Orchestrator's independent check:** 400 random graphs (seed 4242) from the real block library → 332 compiled (68 correctly refused: delay memory or LFOs full), **332/332 accepted by FXCoreCmdAsm and byte-identical**; 3 spill graphs (20–30 filters, with chorus) identical and R15 untouched; emulator vs an independent float model of 20 cascaded filters: max error 1.7e-5. Contracts 0.7.0 (ADR-014). Main: 612 tests.
- **A2 merged** (contracts 0.3–0.5 adoption, IS v1.2 codegen audit with page citations, 9 M2 blocks with docs, sugar bindings → hidden control nodes, header presets). **Verified by the Orchestrator:** every codegen case (24: each block with defaults and with all params bound, plus 3 pot tapers) was given concrete registers/LFO0/`.mem` and run through the official assembler: **24/24 accepted**, and our assembler's output is **byte-identical on all 24**. Instruction semantics hand-checked against IS v1.2 (WRDLD/INTERP delay addressing, CHR depth in R15[30:16], SLS saturation, one-pole k = 0.2303 at 2 kHz). Two A3 tests that hard-coded the old block set were rewritten to test behaviour. Main: 521 tests, 5 Playwright.
- **A1 merged** (encoder, `.hex`, disassembler): 20/20 golden byte-identical; differential fuzz vs the official assembler 0 mismatches (A1: 4 seeds × 1000; Orchestrator's independent generator: seeds 7 and 99 × 400). 69 probe programs back every rule. Main: 413 tests.
- **A3 merged**: real graph/blocks/lowering in the editor, Save/Open, lesson engine (all GoalCheck kinds, hint ladder, reset/skip, progress), first-launch branches, ADR-011 UI. 5 Playwright tests incl. completing u1-l1 by its own steps. Lesson u1-l1 wording fixed; authoring conventions in CURRICULUM.md.
- Official tools 2026.1 + Communicating with the FXCore received. Official assembler runs on Linux (.NET 8); golden files for all 20 examples generated (ADR-012). Protocol facts in `docs/FXCORE_FACTS.md`.
- **A3 merged**: editor shell (palette, React Flow canvas, inspector, bottom dock), Immer-patch undo/redo store, port-type-checked wiring with plain-language refusals, two-way code↔block highlighting, chip-usage meters with "Time per sample" first, virtual pedal transport, welcome dialog, Tauri CLI. Runs on fakes behind `apps/desktop/src/services.ts`. 21 tests + Playwright smoke. Screenshot: `apps/desktop/docs/screenshot-m0.png`. Contracts 0.5.0 (ADR-011).
- **A1 merged**: `.fxc` lexer/parser/expression evaluator (all 20 `Complete_FXC` programs parse with zero diagnostics), ISA table of 54 mnemonics (names and arity only, `encoding: null`), datasheet facts with page citations, Intel HEX reader/writer, golden-parity harness (20 cases skipped until golden `.hex` exist), toolchain/compile/emulator stubs. 110 tests. Main total: 257 passed, 20 skipped.
- **A4 merged**: Sandbox mass-storage backend (`writeRawHex` to `output.hex` or a slot, Intel HEX validation, bank file map), AudioWorklet audio host with passthrough emulator, test signals and meters (clip at -0.5 dBFS per DS_V1), Tauri 2 shell + `fsops` crate. 63 TS + 11 Rust tests. Contracts 0.4.0 (ADR-010). CI runs `cargo test`.
- **A2 merged** (`2286f74`): graph model + Immer mutators, edge/graph validation with beginner messages, deterministic lowering, project save/load + v0→v1 migration, blocks io.input/io.output/util.gain/control.pot with docs gate. 82 tests. Contracts 0.3.0 (ADR-009) adopts A2's proposals.

- Datasheet DS_V1 received; verified facts in `docs/FXCORE_FACTS.md`; contracts 0.2.0 adds the INSCLK budget (ADR-008).

- Monorepo scaffold (pnpm workspaces, TS strict, ESLint, Prettier, Vitest, CI workflow). `pnpm check` is green.
- `packages/contracts` (all cross-agent interfaces as code) + `docs/CONTRACTS.md`.
- ADR-001 stack, ADR-002 fixed point (proposed), ADR-003 project file, ADR-004 third-party code (proposed),
  ADR-005 determinism, ADR-006 programmer interface.
- Local reference material: `ftxnoize/FXCore` and `Sandbox-FXCore` cloned into `docs/reference/` (gitignored).

## Agents

| Agent                | Last merged | Next tasks (not started)                                                                             | Blocked by     |
| -------------------- | ----------- | ---------------------------------------------------------------------------------------------------- | -------------- |
| A1 DSP & Toolchain   | `de431d2`   | Idle. Next: PITCH once the app note arrives; hardware capture comparison once the Sandbox test works | Q1, PITCH note |
| A2 Graph & Blocks    | `e294993`   | Idle. Next: tilt EQ fix (ADR-016); `hearIt: none` docs option (proposal)                             | —              |
| A3 Editor UI         | `bd4762d`   | Idle. Next: try the app in `tauri dev`; use the `hearIt: none` option once it exists                 | —              |
| A4 Hardware & Export | `9ffa58d`   | Idle. Unsigned Windows/macOS test build waits for Steve's go                                         | —              |

## Questions for Steve (batched)

**Answered by documents (thank you):** datasheet DS_V1, Instruction Set v1.2, Communicating with the FXCore,
official tools 2026.1 (assembler, preprocessor docs, dev-board doc). Golden `.hex`/`.lst` for all 20
`Complete_FXC` programs were generated locally with the official assembler (ADR-012). Default I2C address
0x30 is confirmed. The Sandbox licensing question (old Q7) is moot: we don't use that code.

**Still open:**

1. **Clock cost per instruction (INSCLKs).** It's in no document, and the 2026.1 assembler prints "Estimated
   core usage: NOT IMPLEMENTED YET". Does Experimental Noize publish a table, or can you ask them? Until then
   the "Time per sample" meter shows "unknown".
2. **PITCH:** the application note "Pitch Shifting in FXCore" (IS v1.2 p.37 defers to it). The emulator refuses
   PITCH until we have it, so pitch-shift blocks wait.
3. **Emulator details only the chip can answer** (a capture from your pedal will settle them later): LOG2/EXP2
   rounding and their results for 0; whether the MAC saturates −1×−1 before adding; whether SAT64 shifts in
   low-word bits; whether the all-pass adds saturate or wrap.
4. **FV-1 Studio looper code:** where is it and what is its license?
5. **Product:** name/trademark check for "FXCore Studio", telemetry-free builds (assumed yes), minimum OS
   versions.
6. **GooeyCore's new feature:** a sentence or a few screenshots (we can't watch YouTube from here).

## Open UNVERIFIED items from A2 (need hardware or Steve)

- LED polarity: bit set = pin high = light on (fits the MIT Sandbox `both-led-on.fxc`; untested). The pins' state before the first SET is unknown.
- MAXTEMPO stays at the header default 32767 samples, so taps more than ~0.68 s apart at 48 kHz start over (IS p.47). Needs a decision on a preset.

- Polarity of `SWITCH` bits (pressed = 1?) and what `TAPTEMPO` reads before the first taps (units assumed: samples).
- LFO rate coefficients assume 48 kHz (2π·f/fs, DS_V1 p.13); they must be recomputed when the sample rate changes.
- A bound filter cutoff is linear in the coefficient, not in Hz; smoothing is ignored on non-pot bindings.
- **CHR uses R15** (IS p.37): A1's allocator must never hand R15 to a wire while a chorus is in the program.

## Contract requests from A2

All adopted in contracts 0.6.0 (ADR-013).

## Hardware (Steve, 2026-12-06)

- **Steve has a Sandbox pedal** (shows up as a USB drive; drag-and-drop programming). Backend priority 1 (mass
  storage) is therefore the first real target. The HID/ICP backends wait until someone has that hardware.
- Facts from Sandbox firmware 4.6 `code.py` (MIT, read locally):
  - `output.hex` must be lower-case and is read when the program starts; an empty one means "don't run".
  - `0.hex`–`F.hex` may be any case. They are flashed at **every** start and never deleted, so the app must
    delete a slot file once it reports success (flash wear).
  - Lights (code.py 4.6, checked by the Orchestrator): audition = two 10 ms blue blinks, then the status light
    pulses red every 0.5 s and the panel LED (GP2) stays on; flash = two 10 ms purple blinks, then solid green
    for 3 s plus three panel-LED blinks; failure = five 10 ms red blinks. At start the firmware flashes all
    slot files first, then runs `output.hex`.
  - The firmware also emulates an FT260 USB-to-I2C bridge over HID. The official tools may therefore be able to
    talk to it directly (Audition without replugging); UNVERIFIED.
- Restart on file write is CircuitPython's default behaviour and is not disabled in `boot.py`/`code.py`.
  **UNVERIFIED** on Steve's pedal. **2026-12-07:** the programmer who gave Steve the pedal says it must be
  **power-cycled after a patch is copied** (connect with USB-C, drag the file, unplug and replug). Secondhand
  and not yet tested, but this is now the expected flow: Audition/Flash include a replug step as standard.
- **2026-12-07, first connection test on Steve's pedal (Windows):** no drive appears. Windows sees one USB
  device named "RP2040", `USB\VID_2E8A&PID_F00A`, whose only function is a serial port (COM3): no mass storage,
  no HID. Every Sandbox firmware in the MIT repo (dev, disk-hid 4.6, production-prog) sets `vid=0x1209,
pid=0x3911`, product "SandboxFX", and enables the drive and the FT260 HID bridge. So the pedal's RP2040 is
  **not running the Sandbox firmware we know**. 0x2E8A is the Raspberry Pi vendor ID; what PID 0xF00A is, is
  unknown. The MIT `README_FIRST.pdf` documents reflashing the RP2040-Zero (hold BOOT while plugging in, copy
  the `.uf2` to RPI-RP2), which overwrites everything on the RP2040. **Not done:** waiting for the pedal's
  supplier to say which firmware is on it and whether reflashing is OK.
  **Resolved 2026-12-07:** with the supplier's OK, Steve flashed the MIT `firmware/disk-hid/sandbox.uf2` (v4.6,
  SHA-256 1cf29185…7f2d4a, identical to our local reference copy). The pedal rebooted and now mounts as
  SANDBOX-FX. Next: the tremolo test.
- **2026-12-07, first program on real hardware:** Steve dragged `test/fixtures/hardware/sandbox-tremolo/output.hex`
  (built by our assembler, byte-identical with the official one) onto SANDBOX-FX. The status light pulses red
  (running from RAM, as code.py 4.6 says) and **the tremolo works**. Still to report: replug needed or
  automatic, pulses in 10 s (sample rate), USB-only or 9 V power. **Answered:** Steve unplugged and replugged
  (keep the replug step until he has tried a patch sent from the app); about 40 pulses in 10 s, which fits
  48 kHz (a hand count, so ±a few percent); the pedal works on USB-C power and on a 9 V supply; no batteries.
- Known-good test program for the M0 exit: `test/fixtures/hardware/sandbox-tremolo/` (byte-identical with the
  official assembler; 4.00 pulses/s in the emulator).

## Platform decisions

- **Target OS: Windows and macOS** (Steve). Consequences: Tauri installers for both (M5); CI gains Windows and
  macOS runners for `pnpm check` + `cargo test` before hardware backends land; Sandbox drive detection and file
  writes must be tested on both (drive letters vs `/Volumes`); the official-tools shim must find `dotnet` and
  FXCoreCmdAsm on both. Linux stays a dev/CI platform only.

## Resolved between agents

- Gain/pot params reach codegen as linear ratios; A1 does all fixed-point conversion.
- `multri` with an immediate above 1.0 is **unsafe until the instruction-set doc says otherwise**; util.gain
  must not emit it for boosts (A2 follow-up: cap at 0 dB or warn).
- Unconnected inputs use format `'S.31'` (DS_V1 p.10), replacing `'auto'` (A2 follow-up).

## Next steps

1. Verify and merge A2 (codegen audit vs IS v1.2; every block's generated code also run through the official assembler).
2. A1: emulator + allocator/`compile(ir)` so the code pane shows real, assemblable code and the simulator makes real sound.
3. M0 exit: Sandbox backend writes a known-good `.hex` to `output.hex` on a real pedal (needs Q2/Q3).
