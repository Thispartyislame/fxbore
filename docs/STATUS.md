# Status

**Milestone:** M0 — Skeleton & truth · **Contracts:** v0.5.0 · **Updated:** 2026-12-06

## M0 exit check

| Exit criterion (brief §8)                                  | State                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Monorepo + CI                                              | ✅ lint, format, typecheck, 277 Vitest, `cargo test`, Playwright smoke |
| A1 ISA table from the docs                                 | ⚠️ names + arity only; encodings need the Instruction Set doc (Q2)     |
| Assembler parity on 3+ official examples                   | ❌ blocked: Q2 (encodings) and Q5 (golden `.hex`)                      |
| Sandbox backend writes a known-good `.hex` to `output.hex` | ⚠️ code + tests done; not tried on a pedal (Q10, Q14–Q16)              |

## Done

- Instruction Set v1.2 received (local: `docs/reference/FXCore-Instruction-Set-2025.pdf`). A1 resumed on encoder + disassembler.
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

## Agents (all idle; next tasks queued)

| Agent               | Last merged | Next tasks (not started)                                                                                                                                                                     | Blocked by                                                   |
| ------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| A1 DSP & Toolchain  | `92a732f`   | encoder, allocator (`wire` reuse), emulator, disassembler                                                                                                                                    | Q2 Instruction Set doc, Q3 assembler guide, Q5 golden `.hex` |
| A2 Graph & Blocks   | `2286f74`   | adopt 0.3.0/0.5.0 (`wire`, `breaksCycles`, `migrate`, `optional`, ADR-011 ports=params); `S.31` instead of `'auto'`; no `multri` > 1.0; header presets for constants; M2 block params + docs | —                                                            |
| A3 Editor UI        | `414861c`   | ADR-011 wiring = param binding; swap `services.ts` to real `@fxstudio/graph` + `@fxstudio/blocks`; lesson engine + first-launch branches (M2) running `content/lessons/u1-l1`                | —                                                            |
| A4 Hardware & Audio | `a5db6d8`   | zip bank export, worklet URL in Vite, symlink-safe path check, "remove slot files" action                                                                                                    | Q9, Q14–Q16; real emulator from A1                           |

## Questions for Steve (batched)

**Documents needed in `docs/reference/`** (rule zero; nothing below gets guessed):

1. ~~FXCore datasheet~~ **Received (DS_V1).** Facts extracted to `docs/FXCORE_FACTS.md`.
2. ~~"FXCore Instruction Set"~~ **Received (v1.2, Sept 2025)**: 72 encodings, semantics, full SFR table,
   reserved words, directives. **Still missing from it:** clock cost (INSCLKs) per instruction, the `.hex`
   file/header layout and how presets are packed. The official assembler's listing reports clock usage and
   checksums, so a few **listing files + `.hex` outputs from FXCore Asm** (Q5) would cover both.
3. **FXCore assembler user guide:** directive syntax (`.rn`, `.equ`, `.mem`, `.sreg`, `.creg`, `.mreg`…),
   expression grammar and operator precedence, number formats, how presets are packed into the header, and the
   SFR numbers the datasheet leaves out (NOISE, SAMPLECNT, BOOTSTAT, PRGDBRLD, OFLORLD, TAPSTKRLD, TAPDBRLD,
   SWDBRLD). Application note AN-4 "Using the Tap Tempo" too, if you have it.
4. **"Communicating with the FXCore"** (the datasheet's name for the I2C protocol doc): PROG mode, device address (the datasheet says it's set by pins; is `0x30` the Sandbox/eval-board default?), command words for download/execute/
   write-to-flash/RETURN_0, section order and lengths, checksums, timing, and whether **read-back of a slot**
   is possible.
5. **Golden outputs:** the `.hex` that official FXCore Asm writes for each of the 21 programs in
   `Complete_FXC/` (and the assembler version used). Without these, parity tests run only against a
   provisional oracle (see Q7).
6. **Emulator reference:** any hardware captures (input WAV + output WAV per program/pot setting), or access to
   the official simulator, for emulator parity.

**Decisions only you can make:**

7. **Sandbox assembler licensing.** Sandbox-FXCore is MIT, but its assembler, emulator, simulator and
   `FXCoreProgrammer.js` are ports of Experimental Noize's proprietary `fxcoreasmlite`, licensed for
   distribution as part of _that_ application. Can we (a) reuse them, (b) run them locally as a black-box
   oracle for provisional golden files (current plan), or (c) not touch them? Do you have a contact at
   Experimental Noize who could grant us the same permission?
8. **Is `gs.experimentalnoize.com` fair game** to study for UX (not code)?
9. **Sandbox audition behaviour.** The brief says an empty `OUTPUT.HEX` returns the pedal to normal. The
   Sandbox firmware README says hex files are read only **at boot**, and stopping a RAM program needs
   `RETURN_0` over its FT260-emulating HID bridge. Which firmware do your pedals run, and is "Audition" allowed to
   use the HID bridge path?
10. **Hardware on hand:** which of Sandbox pedal / FT260 eval board / FXCORE-ICP / MCP2221 do you have, so we know
    what can be tested for real and in what order?
11. **Target OS for M1 hardware testing** (Windows, macOS, Linux)?
12. **FV-1 Studio looper code** (brief §4.4): where is it, and what is its license?
13. **Product decisions:** app name/trademark check for "FXCore Studio", whether we want telemetry-free
    builds only (assumed yes), and minimum OS versions.

14. **Sandbox firmware version** on your pedals? A4 read `firmware/disk-hid/src/code.py` v4.6: it matches
    `output.hex` only in lower case, so we write lower-case names (ADR-010).
15. **Flash wear:** does the firmware delete or rename a slot file (`0.hex`…) after flashing it? If not, the
    slot is re-flashed on every boot, against a ~10,000-cycle flash endurance (DS_V1 p.5). If so, we'll need a
    "remove slot files after flashing" step.
16. Is a host-written `output.hex` ignored until the pedal is power-cycled, and if so is that acceptable for
    Audition, or should Audition use the HID bridge?

17. **Assembler details** (A1): is the source case-sensitive, what do the `#` and `!` operators mean in
    expressions, how are `.sreg`/`.creg`/`.mreg` values rounded and packed into the header, and how is `.mem`
    laid out in delay memory?
18. **ACC64 halves:** the datasheet diagram labels them ACC64U and ACC64L, but are those the assembler's names?

## Resolved between agents

- Gain/pot params reach codegen as linear ratios; A1 does all fixed-point conversion.
- `multri` with an immediate above 1.0 is **unsafe until the instruction-set doc says otherwise**; util.gain
  must not emit it for boosts (A2 follow-up: cap at 0 dB or warn).
- Unconnected inputs use format `'S.31'` (DS_V1 p.10), replacing `'auto'` (A2 follow-up).

## Next steps

1. Merge agent M0 branches as they go green.
2. When Q1–Q3 land: A1 builds the ISA table with `verified: true` facts and runs parity on 3+ examples.
3. M0 exit: parity green on 3 programs + Sandbox backend writes a known-good `.hex` to `OUTPUT.HEX` on a real
   pedal (needs Q9/Q10).
