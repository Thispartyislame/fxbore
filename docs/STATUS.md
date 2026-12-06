# Status

**Milestone:** M0 — Skeleton & truth · **Contracts:** v0.1.0 · **Updated:** 2026-12-06

## Done

- Monorepo scaffold (pnpm workspaces, TS strict, ESLint, Prettier, Vitest, CI workflow). `pnpm check` is green.
- `packages/contracts` (all cross-agent interfaces as code) + `docs/CONTRACTS.md`.
- ADR-001 stack, ADR-002 fixed point (proposed), ADR-003 project file, ADR-004 third-party code (proposed),
  ADR-005 determinism, ADR-006 programmer interface.
- Local reference material: `ftxnoize/FXCore` and `Sandbox-FXCore` cloned into `docs/reference/` (gitignored).

## Agents

| Agent               | Branch           | Doing now                                                                                                                          | Blocked by                                       |
| ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| A1 DSP & Toolchain  | `agent/a1-dsp`   | Assembler front end (lexer, directives, expressions), Intel HEX I/O, golden-test harness, ISA table skeleton                       | Datasheet + manuals (Q1–Q3) for the opcode table |
| A2 Graph & Blocks   | `agent/a2-graph` | Graph model, edge type-checking, lowering to IR, project save/load + migrations, first 3 BlockDefs (input, gain, output) with docs | —                                                |
| A3 Editor UI        | `agent/a3-ui`    | App shell, React Flow canvas, palette, inspector, code pane, against fakes                                                         | —                                                |
| A4 Hardware & Audio | `agent/a4-hw`    | Sandbox mass-storage backend, AudioWorklet host with a pass-through fake emulator, Tauri shell                                     | Q9–Q11 for audition semantics                    |

## Questions for Steve (batched)

**Documents needed in `docs/reference/`** (rule zero; nothing below gets guessed):

1. **FXCore datasheet** (latest rev): register map, core/MREG/special-function registers, fixed-point formats,
   LFO details, delay memory size, sample-rate/I2S config, instruction count limit, control input ranges
   (pot resolution, switch/tap behaviour), user output behaviour.
2. **FXCore programmer's / instruction manual:** every mnemonic, operand types and ranges, encoding fields,
   cycle behaviour, saturation/rounding rules, what is undefined.
3. **FXCore assembler user guide:** directive syntax (`.rn`, `.equ`, `.mem`, `.sreg`, `.creg`, `.mreg`…),
   expression grammar and operator precedence, number formats, how presets are packed into the header.
4. **I2C programming protocol:** device address (is `0x30` right?), command words for download/execute/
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

## Next steps

1. Merge agent M0 branches as they go green.
2. When Q1–Q3 land: A1 builds the ISA table with `verified: true` facts and runs parity on 3+ examples.
3. M0 exit: parity green on 3 programs + Sandbox backend writes a known-good `.hex` to `OUTPUT.HEX` on a real
   pedal (needs Q9/Q10).
