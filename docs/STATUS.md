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

- **A1 merged** (encoder, `.hex`, disassembler): 20/20 golden byte-identical; differential fuzz vs the official assembler 0 mismatches (A1: 4 seeds × 1000; Orchestrator's independent generator: seeds 7 and 99 × 400). 69 probe programs back every rule. Main: 413 tests.
- **A3 merged**: real graph/blocks/lowering in the editor, Save/Open, lesson engine (all GoalCheck kinds, hint ladder, reset/skip, progress), first-launch branches, ADR-011 UI. 5 Playwright tests incl. completing u1-l1 by its own steps. Lesson u1-l1 wording fixed; authoring conventions in CURRICULUM.md.
- **A1 encoder verified independently** (not yet merged): 20/20 golden `.hex` byte-identical (Orchestrator's own script). Differential fuzz vs official assembler, 400 random programs: 222/222 identical when both accept, but **59 false accepts** (preset width, SFR read/write direction, duplicate presets) and **2 false rejects** (ADDI ±40000). A1 is fixing them and adding a permanent fuzz test; merge after 0 mismatches.
- Official tools 2026.1 + Communicating with the FXCore received. Official assembler runs on Linux (.NET 8); golden files for all 20 examples generated (ADR-012). Protocol facts in `docs/FXCORE_FACTS.md`.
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

## Agents

| Agent               | Last merged | Next tasks (not started)                                                                                                                      | Blocked by                         |
| ------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| A1 DSP & Toolchain  | `92a732f`   | Idle. Next: emulator (functional; clock costs unknown), allocator + `compile(ir)` so the editor shows real assembly                           | clock cost per instruction (Q1)    |
| A2 Graph & Blocks   | `2286f74`   | **Running:** contracts 0.3/0.5 adoption, codegen audit vs IS v1.2, 9 M2 blocks, header presets (ADR-011 part merged)                          | —                                  |
| A3 Editor UI        | `414861c`   | Idle. Next: "Time per sample" must show **unknown**, not "<1%" (fake estimate breaks the no-guesses rule); then real compile once A1 ships it | —                                  |
| A4 Hardware & Audio | `a5db6d8`   | Idle. Proposed next: official-toolchain shim backend (needs Steve's go-ahead + hardware to verify)                                            | Q9, Q14–Q16; real emulator from A1 |

## Questions for Steve (batched)

**Answered by documents (thank you):** datasheet DS_V1, Instruction Set v1.2, Communicating with the FXCore,
official tools 2026.1 (assembler, preprocessor docs, dev-board doc). Golden `.hex`/`.lst` for all 20
`Complete_FXC` programs were generated locally with the official assembler (ADR-012). Default I2C address
0x30 is confirmed. The Sandbox licensing question (old Q7) is moot: we don't use that code.

**Still open:**

1. **Clock cost per instruction (INSCLKs).** It's in no document, and the 2026.1 assembler prints "Estimated
   core usage: NOT IMPLEMENTED YET". Does Experimental Noize publish a table, or can you ask them? Until then
   the "Time per sample" meter shows "unknown".
2. **Sandbox firmware:** version on your pedals; does it delete or rename slot files after flashing (flash
   wear, ~10k cycles); is power-cycling acceptable for Audition, or should Audition use the HID bridge?
3. **Hardware on hand:** Sandbox / dev board / FXCORE-ICP / MCP2221? Which OS for first hardware tests?
   (The official assembler can drive the dev board and ICP; it needs .NET 8.)
4. **FV-1 Studio looper code:** where is it and what is its license?
5. **Product:** name/trademark check for "FXCore Studio", telemetry-free builds (assumed yes), minimum OS
   versions.
6. **GooeyCore's new feature:** a sentence or a few screenshots (we can't watch YouTube from here).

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
