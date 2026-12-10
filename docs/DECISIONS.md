# Architecture decisions

One paragraph each. Status: Proposed / Accepted / Superseded.

## ADR-001 — Stack (Accepted)

Tauri 2 desktop shell (Rust) with a React 19 + TypeScript + Vite front end, pnpm workspaces, Vitest, ESLint
(flat config, typescript-eslint) and Prettier, CI on GitHub Actions (`pnpm lint`, `format:check`, `typecheck`,
`test`). Workspace packages export their TypeScript source directly (`"exports": "./src/index.ts"`) and are
typechecked with `tsc --noEmit`, with no build step between packages; this keeps one source of truth and works
for Vite, Vitest, Workers and AudioWorklets (bundled by Vite). React Flow (xyflow) for the canvas, Zustand +
Immer patches for undo/redo. The DSP core stays pure TS with no DOM or Node APIs; if the emulator is too slow
for real time we port its hot loop to Rust→WASM behind the same `Emulator` interface. **Deviation from the
brief:** a seventh package, `packages/contracts`, owned by the Orchestrator, holds the cross-agent interfaces as
code so CONTRACTS.md cannot drift from what compiles.

## ADR-002 — Fixed-point conventions (Accepted in part; see FXCORE_FACTS.md)

All graph, IR and UI values are engineering units in IEEE double precision. Conversion to the chip's
fixed-point formats happens in exactly one place: `fxcore-core`'s operand encoder, driven by a table of
`FixedFormat` records (`name`, `signed`, `intBits`, `fracBits`, `wordBits`, `verified`). Format names follow
the `S<int>.<frac>` notation the community uses (the delay example in the official repo divides by `2^31 − 1`,
which suggests 32-bit S.31 registers; **confirmed** by datasheet DS_V1: registers, LFOs and audio I/O are
S.31, the MAC is S.63 or S3.60, delay memory holds 16-bit words taken from the top of ACC32, and pots are 12-bit
values in bits 30..19). Rounding is round-half-to-even and
saturating unless the datasheet says the assembler does otherwise; parity with FXCore Asm overrides this ADR.
The inspector's "raw value" toggle shows the encoded bits and the format name from the same table.

## ADR-003 — Project file format (Accepted)

A `.fxstudio` file is UTF-8 JSON matching `ProjectFile` in `contracts/graph.ts`, with
`format: "fxstudio"` and an integer `schemaVersion` (starting at 1). It is written with stable,
alphabetically sorted keys and two-space indentation so diffs stay readable and saves are byte-deterministic.
Loading runs a chain of pure migration functions `vN → vN+1` (in `packages/graph/src/migrations/`), each with
a fixture test; files newer than the app are opened read-only with a warning. Per-block parameter changes
are migrated by `GraphNode.typeVersion` through a `migrate` hook on the `BlockDef`. Audio clips are never
embedded; snapshots and UI layout are.

## ADR-004 — Use of third-party FXCore code (Resolved by ADR-012: Sandbox port not used)

`ftxnoize/FXCore` has no license, so it is a local test fixture only. `Sandbox-FXCore` is MIT, **but** its
assembler, emulator and simulator files carry a notice that they are ports of Experimental Noize's proprietary
`fxcoreasmlite`, with permission granted for distribution "as part of this application" (Sandbox's). Until
Steve confirms otherwise: (a) we vendor none of those files; (b) A1 writes a clean-room assembler and emulator
from the official datasheet and manuals; (c) the Sandbox assembler may be run locally, as a **black-box
oracle only**, to produce provisional golden `.hex` files under `docs/reference/golden-provisional/` until
official FXCore Asm outputs arrive. Its source is not to be read for encodings. MIT files with no porting
notice (e.g. its FT260 wrapper and firmware) may be studied and, if reused, attributed in
`THIRD_PARTY_NOTICES.md`; `FXCoreProgrammer.js` describes itself as "converted from C# hex_it", so it falls
under the same caution as the assembler.

## ADR-005 — Determinism (Accepted)

Graph lowering sorts nodes topologically with ties broken by `NodeId` string comparison. The allocator assigns
resources in that order with a first-fit, lowest-index policy, so the same graph always yields the same
binary. `ProgramImage.digest` (SHA-256 over sections) is snapshot-tested for every recipe and block test.

## ADR-006 — `ProgrammerBackend` takes a `DeviceInfo` (Accepted)

The brief's interface has no device argument, which breaks with two pedals plugged in. Every method takes the
`DeviceInfo` returned by `detect()`. We also add an optional `stopRam(device)`, because the Sandbox firmware
README says deleting `output.hex` does **not** stop a RAM-run program; it uses a `RETURN_0` command over its
FT260-compatible HID bridge instead.

## ADR-007 — `GoalCheck` gains `not` (Accepted, contracts 0.1.1)

Lesson steps such as "delete this wire and listen to the silence" need a negative goal. We add
`{ kind: 'not'; check: GoalCheck }`. Additive; no consumer breaks.

## ADR-008 — Execution-clock budget is a first-class resource (Accepted, contracts 0.2.0)

Datasheet DS_V1 p.7: a program may hold 1024 instructions, but instructions take one or more INSCLKs and only
about 3500 INSCLKs fit in a sample period at 48 kHz (more at lower rates). Running out of time, not slots, is
the limit users will actually hit. We add `'insclks'` to `ResourceKind` and `ChipLimits.insclksPerSample(rate)`.
The meters show both, and the beginner wording is "time per sample". Per-instruction costs come from the
instruction-set document; until then A1 reports INSCLKs as unknown rather than estimated.

## ADR-009 — Wire lifetimes, cycle-breaking blocks, block migrations (Accepted, contracts 0.3.0)

Proposed by A2. (1) `ResourceRequest.lifetime` gains `'wire'`: a block output that lives from its producer to
its last consumer within one sample. The chip has only 16 general core registers (DS_V1 p.10), so the allocator
must reuse wire registers; marking them `persistent` would run out after a few blocks. (2) `BlockDef.breaksCycles`
says explicitly which blocks may close a feedback loop, rather than guessing from `category === 'time'`.
(3) `BlockDef.migrate` is the per-block param upgrade hook promised in ADR-003. All additive.

## ADR-010 — Sandbox file names, backend notes, emulator factories (Accepted, contracts 0.4.0)

Proposed by A4. The Sandbox firmware (MIT, `firmware/disk-hid/src/code.py` v4.6) matches `output.hex` only in
lower case and slot files `0.hex`–`F.hex` in any case, so we always write lower-case names. This deviates from
the brief's `0.HEX`/`OUTPUT.HEX`. Files are read only at boot, so a backend can carry user-facing `notes`
(`ProgrammerBackend.notes`). Emulators are created inside the AudioWorklet, where functions can't be passed in,
so `createAudioEngine` takes an `EmulatorFactory { id, create(sampleRate) }` resolved by id. Rust file commands
write only inside detected removable volumes. That check is lexical (it rejects `..`); resolving symlinks before
the check is a follow-up. CI now also runs `cargo test` for the `fsops` crate.

## ADR-011 — Bindable params are control ports; optional ports (Accepted, contracts 0.5.0)

The M0 UI showed a wire from a Pot into Gain's "Amount" input while the inspector still offered a 0 dB slider:
A3 treated the port and the param as separate, A2 modelled the same thing as `ParamBinding { kind: 'wire' }`.
Rule: every `bindable` number param is drawn as a control input port with the **same id** as the param.
Wiring into it sets `params[id] = { kind: 'wire', from, …shape }` (the graph stores no separate edge), and
unwiring restores the last constant. The inspector then shows "Controlled by <source block title>", derived
from the binding, so no stored label is needed (A3's label proposal is declined). `PortDef.optional` marks
inputs that may stay unwired, so the UI doesn't flag them. Brief §4.2 sugar bindings (pot/switch/tap/lfo)
draw the same way with a ghost source chip.

## ADR-012 — The official assembler is the golden reference, run locally (Accepted)

Steve supplied the official FXCore tools 2026.1. `FXCoreCmdAsm` is a portable .NET 8 program that runs on Linux
via `dotnet`, so we generate golden `.hex`/`.lst` files ourselves, without guessing or a third-party oracle.
They live in `docs/reference/golden/` (gitignored), because they are derived from unlicensed fixtures and a
proprietary tool. Parity tests run wherever `FXCORE_REFERENCE_DIR` holds them and skip with a clear message
elsewhere (including GitHub CI). A local `scripts/golden.sh` regenerates them when someone has the tools. We
never commit or redistribute the tools. **This resolves ADR-004:** the Sandbox assembler/emulator port is no
longer needed for anything and we do not use it. The hex layout and SFR packing are taken from
"Communicating with the FXCore" and checked byte-for-byte against the golden files; where the two disagree,
the official assembler's output wins and the disagreement is logged. Backend order changes: an **official
toolchain shim** (`FXCoreCmdAsm -re / -ee / -x`) comes first for the dev board and ICP, because it already
speaks the documented protocol over HID. A native FT260 backend waits until we have FTDI's own documentation of
the bridge.

## ADR-013 — Codegen presets, wire restore, resource sub-symbols (Accepted, contracts 0.6.0)

Proposed by A2 after the IS v1.2 codegen audit. (1) `CodegenContext.preset(target, value, format)` lets a block
put a constant into the program header (brief §4.2) instead of spending instructions; A2 already used it through a
cast, now it is part of the contract. (2) The `wire` `ParamBinding` carries an optional `restore`, the constant put
back when the wire is removed (ADR-011). (3) `connect(g, from, to, defs?, id?)` and `loadProject(json, defs?)` take
the block defs so they can tell param ports from edges and run per-block migrations. (4) Resource sub-symbols are
fixed, documented in `ir.ts`: for a sine LFO `S`, bare `S` in CHR is `LFOn|SIN`, `S.COS` is `LFOn|COS`, `S.S`/`S.C`/`S.F`
are `LFOn_S`/`_C`/`_F`; for a ramp, `S.R`/`S.F`; a delay `S` is the address of its head. The Orchestrator checked
these by giving all 24 A2 codegen cases concrete resources and assembling them with FXCoreCmdAsm 2026.1: 24/24
accepted, and our assembler's output was byte-identical. Because CHR reads its depth from R15, the allocator must
not give R15 to a wire in a program that uses CHR. Block `cost` still has no `insclks` (unknown, STATUS Q1).

## ADR-014 — Unknown resource usage, block titles in IR, preset formats (Accepted, contracts 0.7.0)

Proposed by A1 with `compile(ir)`. (1) No document gives the clock cost of each instruction (ADR-008), so a number
would be a guess. `ResourceReport.unknown?: ResourceKind[]` lists kinds whose usage cannot be computed; the UI shows
"unknown" for them and ignores their numbers (A1 currently also sets `used.insclks = NaN`). (2) `IRInstance.title?`
lets generated code be commented with the block's title instead of `blockType (nodeId)`. (3) `IRPreset.format` is
`'S.31' | 'int'`, the only two forms `compile` accepts. (4) `byNode` and `AsmLine.origin.nodeId` use IR node ids;
hidden control nodes appear as `owner#param` and the UI maps them with `hiddenOwner()`. (5) `compile` takes an
optional `opts.delayStyle: 'mem' | 'address'`; both give identical bytes (checked with the official assembler).
Verification before merge: the Orchestrator compiled 332 random graphs from the real block library (seed 4242)
plus three register-spill graphs; all were accepted by FXCoreCmdAsm 2026.1 and byte-identical with our assembler,
and the emulator matched an independent float model of a 20-filter chain within 1.7e-5.

## ADR-015 — No `unsafe-eval`; the emulator's speed-up path is WebAssembly (Accepted)

A1 measured the functional emulator (Node 22, single thread): a realistic 54-instruction pedal runs at 29.7×
real time at 48 kHz, but a full 1012-instruction program reaches only 2.3×. On a slow laptop inside a webview's
AudioWorklet that leaves little headroom. The fastest JS option, compiling each program to a JS function, needs
`unsafe-eval` in the Tauri and AudioWorklet content security policy. We decline it: it would weaken the
app's protection against injected code for every page, and patches can come from files other people send. If
full-size programs prove too slow on target machines, the hot loop moves to Rust→WASM behind the same `Emulator`
interface, as ADR-001 already allows. That needs only the narrower `wasm-unsafe-eval`. Until then the meters
warn when a program is long; the warning text gets written once we measure the webviews on Windows and macOS.

## ADR-016 — Shelf EQ costs more for exact shelves (Accepted)

The shelf EQ split the sound with a one-pole low-pass that never reaches zero at half the sample rate, so its
plateaus missed the set gain by up to 13.97 dB (high shelf −15 dB at 10 kHz reached only −3.74 dB at fs/2).
A2 replaced the split with a bilinear first-order low-pass whose pole sits at the corner and whose gain at
0 Hz is exactly 1 however the coefficient rounds; corners above fs/4 take a separate path. Measured over 96
settings (both shelves, corners 30–10000 Hz, −15/−6/+6/+12 dB, 48/32/24 kHz), the worst plateau error is now
0.002 dB. The cost rises from 11 to 15 instructions and from 3 to 4 core registers. We accept it (gate 6): a
shelf that doesn't reach its setting teaches the wrong thing. The slope stays first order, so at 20 Hz /
20 kHz a cut can still fall short of the set dB; the block docs say so. `filter.tilt` uses the same old split
(+4.17 of +6.02 dB at fs/2, 48 kHz) and gets the same treatment next, under this ADR.

## ADR-017 — The pedal's controls are called Pot 1 to Pot 6 (Accepted, Steve)

Steve asked for the pedal's six controls to be called pots, not knobs. Everywhere a user sees one of them, it
is "Pot 1" … "Pot 6": the virtual pedal, the Pot block ("Pot number"), the binding menu, ghost chips,
diagnostics ("already follows Pot 2"), block docs, lessons and the glossary ("Pot (knob)", which explains the
word). The numbering stays 1-based over POT0–POT5. Everyday comparisons ("like turning a volume knob") stay.
The wire/port type that pots, LFOs and switches all produce is called a "control signal". Internal ids
(`index`, `knob-0` test ids, `ui.icon: 'knob'`, lesson id `u1-l4-knobs`) are unchanged so saved projects and
progress keep working. Generated code is byte-identical (1068/1068 official parity rerun by A2).

## ADR-018 — Live guitar input (Accepted, contracts 0.8.0)

Steve asked to plug a guitar in and play the patch live. The audio engine already accepted `{ kind: 'live',
deviceId }`, but nothing let the user pick an interface input, set its level or know the delay. The live source
gains `input?: 1 | 2 | 'stereo'` (an interface usually has the guitar on one input; 1 or 2 feeds that input to
both of the pedal's inputs, as the Sandbox's mono switch does) and `gainDb?`. `AudioEngine` gains three optional
members: `listInputs()`, `onInputMeter()` and `latencyMs()`. They are optional so existing engines and test
fakes keep compiling; the desktop engine (A4) implements all three. Browser audio has no ASIO, so the delay is
whatever the operating system's shared audio path gives; the app shows the measured figure rather than a
promise, and warns to use headphones to avoid feedback.

## ADR-019 — Every sound setting can follow a pot or a switch; choices too (Accepted, Steve; amends ADR-011)

Steve asked that every setting on every block be controllable by a pot or a switch. **Amends ADR-011:** every
`bindable` param gets a control input port with the same id, not only numbers; `enum` and `bool` params are now
bindable where the chip allows. No type change: a choice bound to a pot reads the pot in N equal zones with
1/64-of-travel hysteresis at each boundary; a choice bound to a switch uses the existing
`{ kind: 'switch', off, on }` with `off`/`on` holding **option indices**. Every option is computed each sample
and one is selected, so switching is bit-exact against the constant setting. Stays fixed (structural or
control-block configuration): Pot/Switch number, taper, min/max, smoothing, invert; Tap longest time; LED number;
delay-line sizes (a controlled Time or Depth reserves its longest length). One switch is one bit (DS p.18–19), so
three-way choices need a pot or two switches. **Cost (gate 6):** unbound programs are byte-identical to before;
binding costs extra instructions and core registers per setting, recorded per block in
`packages/blocks/BINDABILITY.md` (largest: resonant filter 19→55 instructions / 6→12 core registers, multi-tap
22→61 / 3→9, shelf 15→41 / 4→9). Core registers, not instructions, are the tighter limit when many settings are
bound at once. **Open:** `util.gain` bound to a control still covers −60…0 dB (cut only), because a boost range
would change the pot feel that the Unit 1 lessons are built on; Drive, Makeup and Shelf boosts keep their full
range. Switch polarity on hardware is UNVERIFIED (STATUS).

## ADR-020 — Gain boosts on a pot too (Accepted, Steve; closes ADR-019's open item)

Steve: "Let Gain boost on a pot too." `util.gain` Amount on a control (pot, switch, LFO, tap or wire) now covers
the param's full −60…+12 dB, mapped straight in dB (EXP2, as for Drive, Makeup and Shelf). The default for a new
binding is that full range, so 0 dB sits at five-sixths of the pot and the top is a +12 dB boost that can clip;
lesson u1-l4 says so, after u1-l3 has taught clipping. **Cost (gate 6):** a bound Amount goes from 2 to 6
instructions (Pot → Gain with its shape 5 → 10), still one core register; a constant Amount is unchanged and
unbound programs are byte-identical. **Behaviour change:** a saved project whose Gain is on a pot with the old
"log" curve now follows a curve in dB (about −45 dB at half-way instead of −12); there is no migration, because
the app is pre-release. A user can pick the "antilog" curve for a feel close to the old one.
`BOUND_GAIN_CAPPED` stays only as a safety net: no library block is cut-only now.

## ADR-021 — Phaser 8 stages and Speed range, square tremolo; pot Speed fix (Accepted, Steve)

For Steve's "Awkward Teen Phase" design: `mod.phaser` gains Stages '8' and a bindable `range` choice (Normal ×1,
Fast ×4; 5 Hz × 4 = 20 Hz, the top of the LFOs' design range, DS_V1 p.13–14), and `mod.tremolo` gains a bindable
`shape` choice (Smooth sine, default; Square from the sign of the sine LFO, hard edged as asked, with audible
clicks on held notes; a soft-edge option can come later, off by default). Defaults keep every existing program
byte-identical, so block versions are unchanged and old projects need no migration. **Bug fix:** with Speed on a
control, the phaser and flanger ran 4× too fast (`setupLfo` assumed a 20 Hz top); the flanger now runs 2.1% slow
and every 0–20 Hz block's pot Speed reads about 0.9% slow (a +1-instruction fix per block, not taken yet).
**Cost (gate 6):** phaser fixed worst 26 → 30 instructions (8 stages, 8 MREGs), all-on-controls worst 49/9 →
72/13; tremolo all-on-controls 9/1 → 24/3; fixed tremolo unchanged (Square is cheaper, 5–6/1). A patch with
many phaser settings on controls is limited by core registers first (Awkward Teen Phase: 13 of 16).

## ADR-022 — Speed on a control is accurate to 0.1% (Accepted, Steve: "Fix the inaccuracy")

Speed bound to a control read 0.9% slow (flanger 2.1%) because the scale immediate is S.15 and truncated
(IS p.11, ADR-012), and the slow end was a further ~1% off from the same truncation in ADDSI. Fix: scale by
c·2^k then `SRA k` (IS p.21, p.17), and add the slow end as `ADDI` + `ADDSI` (IS p.14–15) via `emitRateShape`,
registered with `boundAsRate` in all six LFO blocks. Measured within 0.02% of the pot's reading at 48 and
32 kHz on every curve. **Cost (gate 6):** +2 instructions per bound Speed (+1 on the phaser), no core
registers; constant and unbound programs byte-identical. Also fixed: a time on tap tempo used the wrong slope
outside 50–680 ms (e.g. compressor Release 2.9× too long).

## ADR-023 — What tap tempo means for a setting (Accepted, Steve: "Fix all issues")

A setting on tap tempo follows the time between the last two taps, P. **Time settings (ms, s):** the value is
exactly P, clamped to the setting's range; it is no longer `lo + (R − lo)·P/R` (which was off by up to the
setting's minimum). **Rate settings (Hz):** one cycle per tap, value = 1/P, clamped to the setting's range, so
tapping faster makes the effect faster (before, it ran backwards). Beat divisions (½, 2, 3, 4 cycles per tap) are
a later addition to the binding and would need a contract change. Other units on tap keep today's mapping across
the binding's range. **Amended:** instead of clamping Longest time to the chip's tap limit (MAXTEMPO, header default 32767 samples, only 0.68 s at 48 kHz), lowering raises MAXTEMPO (SFR 44, IS p.41/48) to what the program's taps need, with 3 instructions only when that is above the default; Tap Tempo Longest time is now 50 ms–20 s, default 2 s. Existing projects with a setting on tap change behaviour accordingly; there is no
migration (pre-release).

## ADR-024: MAXTEMPO is a header preset, not code

**Status:** accepted (2026-12-09). Contracts 0.9.0. When a patch's tap tempo has to wait longer than the header default of 32767 samples (ADR-023), lowering used to write MAXTEMPO every sample (WRDLD/ORI/CPY_SC, 3 instructions). MAXTEMPO is SFR 44, 32 bits, settable by `.SREG` (IS v1.2 p.41, p.46), and it is held in the program header's SFR word 7. The official FXCoreCmdAsm 2026.1 accepts `.sreg maxtempo n` and writes n in full in word 7 (A1 checked 19 values against it). So lowering now adds an `IRPreset` with `sym: MAXTEMPO_PRESET_SYM` and format `'int'`, and compile() emits `.sreg MAXTEMPO n`. The preset costs 0 instructions and gives the same tap measurements in the emulator. `IRPreset.sym` may name this one fixed register (no `::`). Any other fixed name, or a value outside 1..2^31-1, is a `PRESET_RANGE` bug. The official tool stops with an Int32 overflow on a decimal preset above 2^31-1, so our encoder refuses one too and compile() writes such values in hex. UNVERIFIED (questions for Steve): the width of the chip's tap counter, whether MAXTEMPO is compared signed or unsigned, and whether a header MAXTEMPO applies from the first sample after a program loads. The `.sreg` line has no origin block in the code pane, because `IRPreset` has no owner.

## ADR-025: Controlled delay times land on the right sample

**Status:** accepted (2026-12-09). Two causes made a delay time on a pot or tap read up to 1.9 samples early (A2 measured this in the emulator).

1. The controlled read `MULTRI ctl, Dmax/32768` (IS p.21) came out one step low. The official assembler encodes an S.15 immediate as trunc(v·(2^31−1))>>16 (ADR-012), so k/32768 became k−1.
2. The shortest time of a binding was added with ADDSI alone (IS p.15), which truncates it.

The fix:

- `emitDelayOffset` (blocks/shared/delayline.ts) writes the scale as (k+½)/32768, which encodes to exactly k. A share that isn't a whole number of samples is scaled by 2^j and then shifted back with `SRA j` (IS p.17). The blocks are delay, pingpong, comb, allpass and multitap.
- Time params are marked with `boundAsLength`, and lowering shapes them with `emitRateShape(…, 'nearest')`, as in ADR-022: ADDI plus ADDSI, with the scale rounded to the nearest step.

Every controlled delay time is now within 0.1 sample, or 0.01% above 1000 samples. That holds at 48 and 32 kHz, on a pot and on tap. The worst case uses 0.29 of that margin.

Cost (gate 6):

- Unbound programs are byte-identical, and the blocks' own instruction counts are unchanged.
- Most Time bindings gain one instruction (the ADDI). A span under 0.49 of the top gains a second one (the SRA).
- A 4-tap multitap at 44.1 kHz gains two SRAs.

LFO rates keep the truncated scale, so their programs don't change. Seven emulator hashes changed, exactly the predicted keys. UNVERIFIED: whether INTERP and MULTRI round the last bit on the chip the way our emulator does (IS p.38, p.21).

## ADR-026: Feedback no longer raises phaser or flanger level

**Status:** accepted (2026-12-09).

**Problem.** Steve heard distortion when playing Awkward Teen Phase live. The stages of these blocks pass every pitch at the same level, so feedback boosts whichever pitch comes round in phase by 1/(1−fb). On held notes, the phaser at 80% feedback was +8 dB louder than its input, and the flanger at 95% was up to +20 dB (+25.8 dB at Mix 100%). A guitar at normal levels clipped the chip output. The short, normalized guitar-riff clip didn't show this.

**Fix.** The feedback loop is now fed (1−|fb|)·in + fb·last instead of in + fb·last:

- Phaser: `SUBS`/`MULTRI` or `MULTRR`/`ADDS` (IS p.15, 21, 20, 14).
- Flanger with constant feedback: the same pattern, using `SUBS` or `ADDS` depending on the sign.
- Flanger with feedback on a control: `ABS`/`MULTRR`/`SUBS`/`CPY_CC`/`MULTRR`/`ADDS` (IS p.14, 20, 15, 23).

**Results.**

- The peak at any Feedback setting is now within 1 dB of the Feedback-0 level, never above it, at 48 and 32 kHz, for 4 and 8 stages and both Speed ranges, with constant or bound feedback.
- Feedback 0 is byte-identical to before.
- Orchestrator check on Awkward Teen Phase with Feedback at maximum: 82 Hz to 2 kHz now measures −2.8 to 0 dB, against up to +8 dB before.

**Side effect.** Negative flanger feedback is now 1.3–3.2 dB quieter at Mix 50%, and has much less bass at Mix 100% (the low-pitch gain is (1−|fb|)/(1+|fb|)).

**Cost (gate 6).**

- Phaser: +1 instruction with feedback.
- Flanger, constant feedback: +1 instruction.
- Flanger, feedback on a control: +4 instructions and +1 core register.

**Verification.** 8 emulator hashes changed, exactly as predicted. Parity is 1798/1798.

## ADR-027: Client test player, a single HTML file

**Status:** accepted (2026-12-09).

**What and why.** Steve needs to send a patch to clients so they can try it. Their choice: one `.html` file that a client double-clicks and that opens in Chrome or Edge, with no install and no account, and working offline.

**The file contains:**

- the virtual pedal: 6 pots, 5 switches, tap, the footswitch, and the 2 LEDs when the program drives them;
- a label beside each control and Steve's notes;
- the Headphones stereo / L / R choice and an output meter with a clip light;
- three sound sources: built-in sounds, the client's own audio file, and live guitar (with the input meter and headphone warning).

**How it works.**

- It runs the same emulator in an AudioWorklet. The worklet code is inlined and loaded from a `data:` URL, so the file needs no server. Chromium refuses a Blob URL worklet on `file://` ("blob:null … failed to load"), which A4 tested side by side; the page's policy allows `data:` for scripts and nothing remote (`default-src 'none'`, page script by SHA-256, `connect-src 'none'`).
- It contains only the program as Intel HEX (`PlayerPayload.programHex`), with no graph and no assembly, so a client can't open or edit the design. The same bytes are what a `.hex` export or Audition writes.

**Code layout.**

- New package `packages/player` (A4): the page, built by Vite into one HTML template. `renderPlayerHtml(payload)` puts the payload into it as JSON, escaped so that `</script>` can't appear.
- Export UI (A3): a "Send to a client…" button in the Simulator tab, which opens a dialog with name, notes and per-control labels and saves `<name> - test player.html`. The player gets the canvas patch (the same bytes as Export .hex), not the A/B side being played.

**Rules.**

- No `eval` and no remote requests: everything is inline, with no CDN and no analytics.
- Text from the payload is put into the page as text only, never as HTML.

**UNVERIFIED.** Safari and Firefox, and real Chrome/Edge on Windows and macOS on `file://` (tested in Linux Chromium). The supported browsers are Chrome and Edge; the player says so.

## ADR-028: The footswitch bypasses in the program; square tremolo edges ease over 2 ms

**Bypass.** The datasheet makes the ENABLE pin an input that the program reads (PIN bit 5, SWITCH bit 15 ENABLEDB, DS_V1 p.18). The chip does not bypass anything by itself. No block read it, so "Whole pedal: Off" changed nothing in the simulator, in the client player or on a pedal without a relay.

From now on, the graph lowering ends every program with a bypass on each Output:

- `out = dry + g · (wet − dry)`, where dry is the chip input of the same channel (IN0 for Left, IN1 for Right), read directly. It does not depend on any Input block in the graph.
- The fade follows ENABLEDB through two equal one-poles in a row (`emitEase`, blocks/shared/ease.ts) whose combined 10–90 % rise is 5 ms, so switching does not click. A single one-pole starts with a sudden change of slope: A2 measured 36× the clean signal's largest second difference at 82 Hz with one, and 1.65× with two. The code computes `out = wet − h·wet + h·dry` with h = 1 − g, so a pedal that is on outputs exactly what it did before, and no difference that could overflow is formed.
- `g` is preset to 1 in the header, so the program starts "on".

This adds a few instructions per Output and one persistent register per program; that resource change is accepted here (§5 gate 6). There are no trails yet: delays and reverbs stop when the pedal is bypassed.

**Square tremolo.** Square used to switch the volume within one sample. On a sustained note that is a click at every edge, which Steve heard. The square's gain now moves through the same two-stage ease with a 2 ms 10–90 % rise:

- The edge's largest second difference, against the clean note's, fell from 35–1206× to 1.3–2.4× at 220 Hz (LFO at 3, 5 and 7.3 Hz) and from about 8550× to 11× at 82 Hz. On a low note, a 2 ms edge bends the wave more than the note does on its own.
- The off half at 100 % depth settles below −150 dB.
- Fixed-depth Square went from 5–6 to 14 instructions; the declared worst case is now 34 instructions and 6 core registers (was 28 / 4). The bypass costs 12 instructions once plus 6 per channel. The largest recipe went from 127 to 161 instructions (the limit is 1024), and each lesson patch grows by 24. The rule that full depth is exactly silent becomes "below −150 dB once settled".

**UNVERIFIED.** That ENABLEDB reads 1 while the pedal is on: the pin is "Enable/nBypass" with a pull-up (DS_V1 p.4), and p.18 only says "debounced level". Also whether a given pedal also has a relay or hardware true bypass on its footswitch. If it does, the program's bypass is never heard there, but it does no harm. This is on the questions list for Steve.

## ADR-029: Switches that a toggle-mode block reads are press buttons in the simulator

A Switch block in **toggle** mode flips its state on each press pulse (SWnPE, IS p.42). That is the job of a momentary footswitch. The app's virtual pedal and the client player showed every switch as an on/off latch, so a toggle-mode block flipped only on every second click. "Off" left the effect on, and the next "On" turned it off. Steve saw this as a tremolo he couldn't remove and a pedal that got more and more confused as he changed settings. The emulator confirms it: with the latch UI, the sequence Off, On, Off, On, Off, On gave silent, full, full, silent, silent, full.

From now on:

- A switch that any toggle-mode Switch block reads is shown as a **press button**: down only while held (pointer, Space or Enter), like Tap.
- Every other switch stays an on/off latch. Switch bindings and momentary blocks read the level, which is what a latching toggle switch gives.
- The app works this out from the graph.
- The player gets it from `PlayerPayload.pressSwitches` (contracts 0.11.0, optional, so older files still open with latches).
- If a switch is read both as a level and by a toggle block, the press button wins, and the app says so on the switch.

The toggle's state starts at 0 from the program header. The app reloads the program after every edit, so edits turn toggles off, as powering the pedal on does.

## ADR-030: Switch-driven settings ease; the program starts in its bypass state; feedback writes round toward zero

Steve's bug hunt found that flipping a switch bound to a setting clicked (up to 1149× the steady wave's largest second difference in Awkward Teen Phase), that a program loaded while the pedal was Off played a burst before its bypass faded in, and that some feedback paths never decayed to silence. Fixes, all in `lower.ts` and the block library:

- **Switches ease.** A switch is a step. Every number setting that a switch binding or a Switch block's output drives now passes through the existing two-stage one-pole ease (`emitEase`), 5 ms 10–90 % (`SWITCH_EASE_MS`; 3 and 4 ms were tried and left the pan and SVF rows above 3×). Cost: 14 instructions and 2 persistent core registers per switch that feeds an eased setting. A Switch block's output is eased once and shared by everything it drives.
- **Choices on a switch fade.** A switch-driven choice (filter type, phaser stages, multitap echoes, tremolo shape) cannot be eased, so the block's audio outputs dip: the gain eases to 0 over 2 ms (`CHOICE_FADE_MS`), the new choice is taken once the gain is below 1/4096, then the gain eases back. The dip lasts about 7 ms. Cost: 20 instructions, 3 persistent and 1 temporary core registers per choice, plus 2 instructions per audio output. The phaser's Speed range is exempt (it changes only the sweep speed, which is already smooth). A choice heard steady through the fade is within 3e-8 of the fixed choice (the gain is full scale, 1 − 2^-31).
- **The first sample is known.** One persistent register (`FIRST_SAMPLE_SYM`), preset to all ones (`.creg rN -1`) and cleared at the end of every sample (2 instructions), lets the eases and the bypass jump straight to their targets on the first sample (`emitEaseSnap`, 6 instructions each). A program loaded with a switch on starts on, and a program loaded while the pedal is Off starts bypassed: the largest difference from the clean input fell from a burst up to −0.1 dBFS to −162.6 dB. The bypass block went from 12 to 19 instructions; with the flag, +9 per program.
- **Feedback writes round toward zero.** The emulator's delay write keeps the top 16 bits of ACC32, which is a floor, so a small negative value never decays: tails stopped at a constant offset (reverb at Decay 100 held −49.7 dBFS of DC; comb, flanger and multitap from −67.8 to −76.3 dBFS). Rounding to nearest left limit cycles (reverb −60 dBFS). Before each feedback write, `emitWriteTowardZero` adds 0xFFFF to negative values (4 instructions, one temporary register): delay, comb, ping-pong, flanger and multitap +4, reverb +16. All those tails now reach exactly 0. The trade-off: the quiet end of a long reverb dies a little sooner (Decay 100: T60 over 0.5–2.5 s from 9.9 s to 8.9 s; the first second is 9.3 s).
- **Metal has a DC blocker** (10 Hz, after its post filter; +5 instructions, +1 register): its output had a steady −0.15 (defaults) to −0.43 (Low 100) offset; now below 5e-4.
- **Smaller fixes:** the one-pole high-pass's fixed coefficient is chosen so that the Cutoff is exactly −3 dB (was −3.6 at 1 kHz, −17.6 at 20 kHz). The low-pass is unchanged. With Mode on a control, each mode keeps its own coefficient (a fixed Cutoff's two are header presets). Drive and Asym divide the soft clip's slope out of the drive, so a quiet note gets exactly Drive plus Level (the drive previously added 3.5 dB). For a bias on a control, the slope is computed with a cubic (within 0.04 dB). Tilt is a bilinear split whose corner is the pivot moved by the tilt, so the pivot stays flat (+2.95 dB → −0.01 dB); a Pivot on a pot fits that corner directly. Multitap's first echo is at half loudness, so plucks and held notes no longer pass the input level. The delay docs now describe the measured behaviour: at 95 % feedback each echo is only a little quieter, but none grows on its own.
- **Declared costs (quality gate 6):** onepole 18/4 → 25/6, asym 26/5 → 36/6, metal 111/12 → 116/13, tilt 26/5 → 33/7, flanger 21/3 → 25/4, comb and delay 6/1 → 10/2, multitap 61/9 → 70/10, ping-pong 18/5 → 22/6, reverb 62/7 → 78/7 (instructions / core registers, worst case).

**UNVERIFIED.** Whether the chip's delay-memory write truncates (floor) or rounds, as the emulator assumes floor. If it rounds, the toward-zero step is harmless but not needed. Also whether header preset registers, SWITCH and ENABLEDB already hold their values on the first sample after a load. Both are on the questions list for Steve.
