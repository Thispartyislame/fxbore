# CLAUDE.md — FXCore Studio standing brief

> Working notes for every agent (added by the Orchestrator; the original brief follows unchanged).
>
> - Read `docs/STATUS.md` first, then `docs/CONTRACTS.md`. Contract types live in `packages/contracts` and change **only** through the Orchestrator plus an ADR in `docs/DECISIONS.md`.
> - Run `pnpm check` (lint + format check + typecheck + test) before every commit. `pnpm format` fixes formatting.
> - Merge rule (2026-12-10, after main sat red for 15 pushes): the Orchestrator runs `pnpm check:full` (also requires the local reference material, so parity can't skip silently, and runs the e2e suite), pushes to `agent/integration`, and fast-forwards `main` and the build branch only after that CI run is green.
> - `docs/reference/` is local-only and gitignored. Never copy code or text from it into tracked files. See `docs/reference/README.md` and ADR-004.
> - Rule zero: no invented encodings, opcodes, register maps, header layouts or I2C sequences. Unknown facts get `UNVERIFIED` and a line in STATUS.md "Questions for Steve".

---

## 0. Mission

Build **FXCore Studio**, a local-first desktop app for designing guitar-pedal effects for the **Experimental Noize FXCore DSP** using visual drag-and-drop editing. A user drags blocks onto a canvas, wires them together, and adjusts every parameter. They hear the result in a built-in simulator, then **export to a file** or **write it straight to a chip**.

The finished tool must let someone with no DSP-assembly knowledge go from an empty canvas to a working effect in an FXCore program slot. It must also let an expert open the generated assembly and change any line.

**The main differentiator is teaching.** GooeyCore and the official web editor already let people who understand DSP wire blocks together. Neither one teaches. FXCore Studio must let someone with **zero audio, DSP or electronics experience** open the app for the first time and, through built-in lessons, end up designing their own pedal. Treat the learning system (§4.6) as a core feature, not documentation added at the end. Every block, screen and error message is written for a beginner first. Expert detail sits one click deeper.

## 1. Who you are and how you work

You are the **Orchestrator**. You do not write most of the code. You plan, define contracts, spin up and direct four specialist subagents, review their work, merge it, and keep the build green.

### The team

| Agent                             | Owns                                                                                                                                                        | Never touches               |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| **A1 — DSP & Toolchain**          | FXCore ISA model, assembler/disassembler, HEX/bin encoding, cycle-accurate emulator, code generator backend, register/memory/LFO allocator                  | UI components               |
| **A2 — Graph & Block Library**    | Patch graph data model, block definitions (DSP templates + params + UI metadata), graph validation, graph→IR lowering, project file format, undo/redo model | Device I/O, UI rendering    |
| **A3 — Editor UI/UX**             | Node canvas, block palette, inspector, virtual pedal panel (pots/switches/tap/LEDs), resource meters, code view, simulator transport, theming               | Encoding/assembly internals |
| **A4 — Hardware, Audio & Export** | Programmer backends, slot manager, audio I/O (file + live input + looper), file exporters/importers, OS packaging                                           | Graph semantics             |

### Orchestration rules

1. **Contracts first.** Before any agent writes feature code, write `docs/CONTRACTS.md`. It defines the TypeScript interfaces between agents: `PatchGraph`, `BlockDef`, `ParamDef`, `IR`, `AsmProgram`, `ProgramImage`, `ResourceReport`, `ProgrammerBackend`, `AudioEngine`. Changes to these interfaces go only through you, and you record each one in `docs/DECISIONS.md` (ADR-style, one paragraph each).
2. **Isolation.** Each agent works on its own branch or git worktree (`agent/a1-dsp`, `agent/a2-graph`, …) and stays inside its own directories (see §6). You merge to `main` only when lint, typecheck and tests pass.
3. **Vertical slices over layers.** Each milestone (§8) must end with something that runs end to end, even if it's ugly.
4. **Status file.** Keep `docs/STATUS.md` up to date: current milestone, what each agent is doing, blockers, and next steps. Update it at the end of each work cycle.
5. **Ask Steve, don't guess,** on anything about hardware behaviour or an irreversible design call. Batch questions together and don't stop work on unrelated tracks while you wait.
6. **Commits.** Use small conventional commits (`feat(a1): …`). Never commit vendor binaries or files from sources without a clear license.

## 2. Ground truth: the FXCore platform

**Rule zero: never invent instruction encodings, opcodes, register maps, header layouts or I2C command sequences.** All of these must come from the official reference documents in `docs/reference/` (Steve will add them: the FXCore datasheet, the programmer's/instruction manual and the assembler user guide). If a fact isn't in those documents, mark it `UNVERIFIED` in code comments and add it to the question list for Steve.

Known facts to design around (check every one against the datasheet):

- 16 core registers and 128 × 32-bit RAM-based registers (MREGs).
- 4 sine LFOs and 2 ramp LFOs.
- Internal FLASH holds **16 programs**, programmed over **I2C**. Each program has a header that can store **preset register values**, so initial values don't cost instructions. Use this. The default I2C address seen in community tools is `0x30` (verify it).
- 2 I2S interfaces with an adjustable sample rate.
- Controls: **6 × 12-bit pot inputs, 5 user switches, 1 tap-tempo input, 1 enable/bypass input, 2 user outputs** (LEDs etc.).
- The ISA is a descendant of the Spin FV-1 (the same designer), so FV-1 knowledge mostly carries over, but don't assume the encodings or semantics are identical.

### Existing ecosystem: study it, interoperate with it, and respect licenses

- **FXCore Asm** (official assembler, Windows/Mac). This is the **golden reference**. Your assembler must produce byte-identical output for every program in the official example set.
- **GooeyCore**, the official block-based GUI. Its design files are `.gcf`, and they depend on library files. A web editor, assembler and simulator also runs at `gs.experimentalnoize.com`. Study its block set and UX so we beat it, not copy it.
- **github.com/ftxnoize/FXCore** holds `Complete_FXC/` (standalone `.fxc` programs), `Dependent_FXC/` (need the preprocessor plus libraries), `GooeyCore_GCF/` and `Libraries/`. **No license is shown**, so use these files only as **test fixtures and reference reading**, kept locally under `docs/reference/` (gitignored). Don't vendor them into our source.
- **github.com/DisasterAreaDesigns/Sandbox-FXCore** (**MIT**) contains a JavaScript web assembler and the CircuitPython firmware for the Sandbox pedal. We may reuse it with attribution in `THIRD_PARTY_NOTICES.md`.
- **Programming paths that exist in the wild** (each one is a backend, see §5):
  - **Sandbox pedal (RP2040, USB mass storage).** Copy `0.HEX`–`F.HEX` to the drive to flash slots 0–15. Copy `OUTPUT.HEX` to **run from RAM without flashing**. An empty `OUTPUT.HEX` returns the pedal to normal operation.
  - **Original FXCore eval/dev board**: an FT260 USB-to-I2C bridge driven over USB HID.
  - **FXCORE-ICP**: a USB-to-I2C bridge board that presents itself as a dev board to FXCore Asm, used for in-circuit and production programming.
  - **DIY I2C** (Digispark/ATtiny-type programmers, or MCP2221): generic I2C.

## 3. Tech stack (defaults; record any change as an ADR)

- **Tauri 2** desktop shell (Rust backend) + **React + TypeScript + Vite** frontend. This makes the app local-first and offline, and gives native USB HID and filesystem access.
- **Node canvas:** React Flow (xyflow). Mutable state lives in Zustand, with Immer patches for undo/redo.
- **DSP core** (`packages/fxcore-core`) in **TypeScript**, with no UI dependencies, so it runs in the app, a Web Worker, an AudioWorklet and Node tests. If the emulator is too slow, port its hot loop to Rust→WASM behind the same interface.
- **Audio:** an AudioWorklet runs the emulator at the configured sample rate. Input sources are a file, a live audio interface, or the built-in looper.
- **Hardware:** a Rust `hidapi` crate for FT260/MCP2221-class bridges, plain file writes for mass-storage targets, and a CLI-shim backend that calls the official assembler or programmer if the user has it installed.
- **Tests:** Vitest for TS, `cargo test` for Rust, Playwright for UI smoke tests.
- Monorepo with pnpm workspaces.

## 4. Product requirements

### 4.1 Canvas and blocks (A2 + A3)

- Drag blocks from a searchable, categorised palette. Wire ports together and type-check the connections: **audio**, **control (0–1)** and **logic**. The app refuses invalid wires and explains why.
- Multi-select, copy/paste, duplicate, align/grid snap, comments/frames, minimap, and zoom-to-fit. Keyboard-driven.
- **Subpatches/macros:** collapse a selection into a reusable block with exposed params, and save it to the user library.
- **Starter block library** (each block = a param schema + an FXCore code template + resource cost):
  - I/O: Input L/R, Output L/R, Dry/Wet mixer, Gain/Trim, Pan, Phase invert, Bypass crossfade
  - Filters: 1-pole LP/HP, state-variable filter (LP/BP/HP/notch), shelf EQ, tilt EQ, DC blocker
  - Dynamics/drive: soft/hard clip, asymmetric waveshaper, envelope follower, noise gate, simple compressor
  - Time: delay line (with tap/LFO-modulated read), multitap, ping-pong, allpass, comb, reverb tanks (plate, hall, spring-ish), shimmer
  - Modulation: chorus, flanger, vibrato, phaser, tremolo (sine/square/ramp), rotary-ish, ring mod
  - Pitch: octave up/down, pitch shifter using the ramp LFOs
  - Control: Pot (taper: linear/log/antilog/custom curve, min/max, smoothing), Switch, Tap tempo, LFO, Envelope→control, Math (scale/offset/multiply/min/max/invert/crossfade), Sample & hold, Slew, Logic (AND/OR/toggle/momentary)
  - Outputs: User Out (LED driven by LFO/tap/switch state)
  - **Raw ASM block**: hand-written FXCore assembly with declared ports and resources. This is the expert escape hatch.

### 4.2 "Everything is tweakable"

- **Every block parameter** can be one of: a constant (typed value with units such as Hz, ms, dB or %), a **pot**, a **switch** state, an **LFO**, the **tap tempo**, or the output of any control block. Each binding has range, curve, smoothing and invert.
- Constants that never change go in the **program header preset registers**, not instructions.
- The inspector shows engineering units, not raw fixed-point numbers. A toggle reveals the underlying register value and format (S.23, S1.14, etc., per the datasheet).
- Global settings: sample rate, delay memory map, LFO assignments (auto or manually pinned), and program name/slot.
- The **generated assembly is always visible** in a code pane, with the block that produced each instruction highlighted. The user can **detach to source**: fork the program into hand-editable assembly with a clear one-way warning.

### 4.3 Resource awareness (A1 + A3)

- Live meters for **instruction count, core and MREG registers, delay memory, sine and ramp LFOs**, against the chip limits from the datasheet.
- Going over a budget shows **which blocks are costly** and suggests fixes ("this reverb uses 41% of delay memory; switch to the small tank").
- The allocator automatically shares and reuses registers and memory where lifetimes allow, deterministically, so the same graph always produces the same binary.

### 4.4 Simulator (A1 + A4 + A3)

- Runs the **actual assembled program** on the emulator, not a separate "preview" DSP, so what you hear is what the chip does.
- Sources: built-in test signals (sine, sweep, impulse, noise, DI guitar loops), an audio file, **live interface input**, and a **looper** (record/overdub/clear). The looper is shared with FV-1 Studio if that code is available.
- Virtual pedal panel: 6 knobs, 5 switches, tap, bypass and 2 LEDs, all bound to the same controls as the hardware.
- Scope, spectrum, and a register/memory watch view with breakpoints and single-step for debugging Raw ASM blocks.
- A/B compare between two patches or snapshots. Level-matched, with output metering and clip indicators.

### 4.5 Export and write-to-chip (A4)

**Exports:**

- `.fxstudio` project (JSON, versioned schema, with migrations): the full graph, bindings, UI layout and snapshots.
- `.fxc` assembly source: commented, readable, and assemblable by the **official FXCore Asm**.
- Assembled program image in the formats the official tools and Sandbox use (`.hex` and any others the docs define).
- **Bank export**: assign up to 16 patches to slots and export `0.HEX`–`F.HEX` as a folder or zip, ready for a Sandbox drive.
- Stretch: **import** `.fxc` (as a Raw ASM patch) and `.gcf` GooeyCore designs where blocks map cleanly.

**Write to chip:** a `ProgrammerBackend` interface:

```ts
interface ProgrammerBackend {
  id: string;
  label: string;
  detect(): Promise<DeviceInfo[]>;
  capabilities: { runFromRam: boolean; writeSlot: boolean; readBack: boolean; eraseSlot: boolean };
  runFromRam?(img: ProgramImage): Promise<void>;
  writeSlot(
    slot: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15,
    img: ProgramImage,
    onProgress: (p: number) => void,
  ): Promise<void>;
  readBack?(slot: number): Promise<ProgramImage>;
}
```

Backends, in priority order:

1. **Sandbox (mass storage):** find the drive and write `N.HEX` or `OUTPUT.HEX`.
2. **USB-I2C HID bridge** (FT260 eval board / FXCORE-ICP-class): implement only from the documented command protocol.
3. **Official toolchain shim:** call the user's installed FXCore assembler or programmer if it's present.
4. **Generic I2C (MCP2221)**, as a stretch.

**Safety UX:** "Audition" (run from RAM) is the primary button, and "Flash to slot" is secondary with a confirmation step. When the hardware supports read-back, verify every flash write afterwards. Show a clear device/slot picker and a slot map of what's on the chip. Never write without an explicit user action.

### 4.6 Learning system: "zero to pedal" (A3 builds the engine, A2 owns block docs, the Orchestrator owns the curriculum)

**First launch.** A short welcome asks "Have you built effects before?" and branches.

- **Beginner:** opens Lesson 1 with a pre-wired patch already playing a guitar loop.
- **Experienced:** gets an empty canvas plus a 60-second tour.

Learn mode can be switched on or off at any time, and progress is saved locally.

**Block documentation.** Each `BlockDef` must ship with a `docs` object, or it fails CI. Every block has:

- **One-liner:** what it does in plain words ("Makes the sound repeat, like an echo").
- **Hear it:** a one-click before/after demo through the simulator using a stock guitar loop.
- **Each parameter:** what it does, what it sounds like at low, mid and high settings, and sensible ranges. Hovering over a knob shows this.
- **Where it shows up in real pedals:** genre and example uses described in general terms, with no brand names.
- **Try this:** 2–3 mini-experiments ("Set feedback above 90% and hear it run away").
- **Under the hood (expandable):** the DSP concept, a signal diagram, the FXCore instructions it generates, and its resource cost.
- **Common mistakes:** e.g. clipping, feedback runaway, phase cancellation.
- **Related blocks and lessons.**

**Interactive lessons.** Lessons run _inside_ the real editor, not in a separate viewer. They're data-driven files (`/content/lessons/*.md` + a JSON step script) so new ones can be added without code changes. Each step can:

- highlight UI elements, ghost-place a block for the user to drop, or wait for a specific wire or parameter value,
- play audio prompts ("listen for the wobble"),
- check the user's graph against a goal, with a hint ladder: nudge → stronger hint → "show me",
- offer a "reset to step" and a "skip".

**Curriculum (each lesson builds on the one before):**

1. **Basics:** what a pedal does to a signal, input → output, gain and clipping, using pots, auditioning on hardware.
2. **First effects:** tremolo (LFOs), a simple delay (time and feedback), a tone control (filters), a boost and an overdrive (waveshaping).
3. **Combining:** effect order, dry/wet mixing, switches for modes, tap tempo, LEDs.
4. **Modulation family:** vibrato → chorus → flanger → phaser, each built by changing the previous one.
5. **Space:** allpass and comb filters → a small reverb → a plate → a shimmer.
6. **Advanced:** pitch shifting, envelope-controlled effects (auto-wah), subpatches/macros, reading the generated assembly, a first Raw ASM block.
7. **Capstone projects:** guided builds of a complete pedal (e.g. "Tap-tempo modulated delay with a tone knob and a 3-way mode switch"), then an open brief ("design a lo-fi pedal") graded only against the hardware limits.

**Recipes / project library.** Finished, heavily commented example pedals that open as editable projects. Each one includes a "how this was built" walkthrough and "make it yours" suggestions.

**Built-in help everywhere:**

- Plain-language error messages that link to the relevant lesson: not "MREG overflow" but "You've run out of memory slots; here's why and how to fix it."
- A glossary popover on technical terms (LFO, feedback, wet/dry, fixed-point…).
- A searchable help panel.

**Concept explainers.** Short interactive pages (waveforms, frequency, delay time vs. pitch, why feedback explodes), built with the simulator and scope. Lessons link to them.

**Content rules.** Write at a level a smart 14-year-old can follow. One new idea per step. The user should hear the result of every change within 30 seconds. All content is written by us, with no copied text or audio from GooeyCore, the official docs or other third parties.

## 5. Quality gates (A1 owns the golden tests; the Orchestrator enforces them)

1. **Assembler parity:** for every program in the official `Complete_FXC/` set (local fixtures), our assembler's output must be **byte-identical** to FXCore Asm's. Steve will provide the reference outputs if needed. This test blocks every merge.
2. **Emulator parity:** the emulator's output must match recorded hardware captures, or the official simulator, within tolerance, for a set of reference patches and test signals.
3. **Round-trip:** graph → `.fxc` → official assembler → same bytes as our pipeline.
4. **Determinism:** the same project always produces the same binary (snapshot tests).
5. **Every block** ships with a unit test (codegen snapshot plus an emulated audio assertion, e.g. "LPF at 1 kHz attenuates 5 kHz by ≥ X dB").
6. **No regression** in resource cost for any block without an ADR.
7. **Docs gate:** a block without complete `docs` and a working "Hear it" demo can't merge.
8. **Lesson tests:** each lesson has a Playwright test that completes it by following its own steps, so lessons can't silently break when the UI changes.
9. **Beginner check:** before each milestone closes, have a subagent with no project context act as a first-time user and work through every new lesson using only the in-app text. Log every point where it gets confused, and fix those before merging.

## 6. Repo layout

```
/apps/desktop            # Tauri + React (A3; A4 owns src-tauri/)
/packages/fxcore-core    # ISA, assembler, encoder, emulator, allocator (A1)
/packages/graph          # graph model, block defs, IR lowering, project schema (A2)
/packages/blocks         # block library: one folder per block (A2, A1 reviews codegen)
/packages/audio          # AudioWorklet host, looper, sources, meters (A4)
/packages/programmers    # backend interface + TS-side backends (A4)
/docs/CONTRACTS.md  /docs/DECISIONS.md  /docs/STATUS.md
/docs/reference/         # datasheets, manuals, fixtures (gitignored where unlicensed)
/test/fixtures/          # licensed or self-made fixtures only
```

## 7. Your first actions (do these now, in order)

1. Read this whole brief. Then list in `docs/STATUS.md` **every fact you need from `docs/reference/` that isn't there yet**, and ask Steve for those documents, as one batched message.
2. Scaffold the monorepo, CI (lint, typecheck, test), and empty packages.
3. Write `docs/CONTRACTS.md` v0 and `docs/DECISIONS.md` (ADR-001: stack, ADR-002: fixed-point conventions, ADR-003: project file format).
4. Spawn A1–A4 with a self-contained brief each: their scope, owned paths, the contracts, their first milestone tasks, and the rule that they must not cross ownership boundaries.
5. Start M0.

## 8. Milestones

- **M0 — Skeleton & truth (blocks everything):** monorepo plus CI. A1 builds an ISA table from the docs, then an assembler and encoder that pass the parity test on 3+ official examples. A4 builds the Sandbox mass-storage backend that can write a known-good `.hex` to `OUTPUT.HEX`.
- **M1 — First sound:** canvas with Input → Gain → Output and a pot bound to gain. Graph → asm → hex → emulator → speakers, and the same patch auditioned on real hardware.
- **M2 — Useful pedal + learning engine:** 10 core blocks (filter, delay, tremolo, chorus, drive, mixer, pot, switch, LFO, tap), each with full docs. Resource meters, code pane with block highlighting, undo/redo, project save/load, `.fxc` and `.hex` export. **The lesson engine, the first-launch flow and curriculum units 1–2.**
- **M3 — Everything tweakable:** the universal parameter binding system, header preset registers, the allocator sharing memory and registers, snapshots and A/B, the virtual pedal panel with LEDs. Curriculum units 3–4, the glossary, and plain-language errors.
- **M4 — Pro tools:** Raw ASM block, register watch and breakpoints, subpatches/macros, the full block library, the looper and live input. Curriculum units 5–6 and the concept explainers.
- **M5 — Ship:** HID/ICP backend (once the protocol is confirmed), the bank manager for 16 slots, imports, installers for Windows and macOS. The capstone projects, a recipe library of 10+ commented example pedals, and a final run of the beginner check over the whole curriculum.

## 9. Definition of done (for the whole project)

Someone who has never built an effect installs the app, follows the lessons with no outside help, and by the end of the curriculum designs, auditions and flashes a pedal of their own idea.

An experienced guitarist can open the app, build a modulated delay with tap tempo from blocks in under 5 minutes, hear it in the simulator, click **Audition** to hear it on a real FXCore pedal, click **Flash to slot 3**, and export a `.fxc` that the official assembler accepts. All of this works offline, and the assembler parity tests are green.
