# @fxstudio/fxcore-core

A1's package: the FXCore ISA model, assembler, encoder, disassembler, `.hex` container, emulator and
allocator. Pure TypeScript with no DOM or Node APIs in `src/`.

## Status

| Part                                                     | State                                                                                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lexer, parser, expressions, symbols (`src/asm`)          | matches the official assembler on all golden files and probes                                                                                      |
| ISA table (`src/isa`)                                    | 72 instructions with opcode, operand kinds and fields (IS v1.2), all verified                                                                      |
| Encoder, `toolchain.assemble`                            | words, listing, presets, four image sections, digest                                                                                               |
| `.hex` container (`src/hex/image.ts`), `toHex`/`fromHex` | byte-identical to FXCoreCmdAsm 2026.1: **20/20 golden files, 30/30 probe outputs, 39/39 rejected probes rejected; differential fuzz 0 mismatches** |
| Disassembler, `toolchain.disassemble`                    | round-trips random words of all 72 instructions                                                                                                    |
| `compile`, emulator, `runProgram`                        | `compile` checked by the official assembler (88/88 byte-identical); emulator runs every instruction but PITCH, see `src/emulator.ts`               |

Tests that need local reference material read `FXCORE_REFERENCE_DIR` (default `/home/user/docs/reference`)
and skip with a message when it is missing. `test/golden.test.ts` compares the official examples;
`test/probes.test.ts` runs our own probe programs in `test/probes/`. Their official outputs stay in
`$FXCORE_REFERENCE_DIR/probes` (not committed, ADR-004). A probe whose first line says `official: error` was
rejected by the official assembler, and ours must reject it too. `test/fuzz.test.ts` generates 1000 random
programs (fixed seed, `test/fuzz/generate.ts`), assembles them with the official tool when `dotnet` and the tool
are installed (cached in `$FXCORE_REFERENCE_DIR/fuzz-cache`) and requires the same accept/reject decision and a
byte-identical `.hex` for every one. `FXCORE_FUZZ_SEEDS=1,2,3` explores other seeds.

## Rendering audio in tests: `runProgram`

`runProgram(image, [left, right?], controls?, frames?)` returns `[OUT0, OUT1]` as `Float32Array`s. Each call
loads the program fresh (pure); `controls` is one `ControlState` or a sorted list of `{ at, controls }`
changes; a missing channel is silence. It allocates only its outputs. Example in `test/run-program.test.ts`
(a one-pole low-pass checked against its transfer function).

## Emulator throughput (Node 22, this dev container, `test/emulator-perf.test.ts`)

Realistic pedal from the real blocks (drive, tone, chorus, delay, mixer; 54 instructions): about 27x real
time at 48 kHz. A 1012-instruction program: about 2.2x (about 107 M instructions/s). Output is locked by
SHA-256 hashes of 40 rendered test graphs (`test/emulator-regression.test.ts`).

## Rules confirmed by golden files or probes

- Instruction word: opcode byte in bits 31:24, R field 23:16, M field 15:0 (IS v1.2 p.10).
- Jump OFFSET = target − pc − 1. Jumping to a label after the last instruction is an error (e02).
- S.15/S.7 fields: `floor(trunc(v·(2³¹−1)) / 2^(31−N))`. Accepted range −1.0 … 1 − 2⁻³¹, so 1.0 is an error
  (p02, p11, p15, e04, e06, e10, e14).
- Integer fields: a bare decimal literal must lie in −1.0 … 1 − 2⁻³¹ and is then truncated (`andi r0, 0.99` → 0,
  `-1.0` → 0xFFFF; `1.7`, `1.0`, `-1.5` are errors). Computed values, including `(1.5)`, are just truncated
  (`0.1*32767` → 0x0CCC, `-7/2` → −3) (p13, p31, e01, e34–e36).
- SImm16 (ADDI) and Imm16 both take −65536…65535 and keep the low 16 bits (`addi acc32, 40000` → 0x9C40,
  `-40000` → 0x63C0) (p21, p29, e11, e27–e29). Imm5 takes 0…31; delay addresses 0…32767 (e30–e33).
- Selectors: CHR 4 bits, PITCH and SET 6 bits. PITCH bit 1 (unused by the IS) is encoded as written (p32, e37–e39).
- SFR direction follows the IS v1.2 table: CPY_SC to an R register and CPY_CS from a W register are errors
  (p23, e23, e24).
- `.sreg` widths: POTn_K 5 bits, the five reload registers 16 bits, the rest 32. A value fits if
  −2ʷ ≤ v ≤ 2ʷ − 1 (fractions count as their S.31 integer); the low bits are stored (p22, p24–p28, p30, e17–e19,
  e25, e26).
- Each register may be preset only once (e20–e22).
- Presets: a bare integer literal (`5`, `-1`, `0x10`) or a symbol defined from one is stored raw. Any other
  value, including `(7)` and `4/2`, is an S.31 fraction `trunc(v·(2³¹−1))`, allowed from −1.0 to 1 − 2⁻³¹.
  `-0x10` is an error (p03, p12, p16, e03, e05, e12, e13, e15, e16).
- `.mem` blocks are placed in declaration order from 0, SIZE+1 words each. `name#` = base + size and
  `name!` = size (golden files, p08).
- Names, mnemonics and directives are case-insensitive, and redefining a name in another case is an error
  (p07, e08).
- Only OFLRLD is accepted. OFLORLD (the datasheet spelling) is an error (p05, e00).
- No exponent notation (e03, e07). Binary `0b101` works (p17).
- Expression precedence, from loosest to tightest: shifts < `&`/`|` (one level) < `+ -` < `* /` < `^` (power,
  left to right) < unary minus. `round` rounds halves to even (p17–p20).
- SET packs `USERn|bit` as `n<<5 | bit`. `USER0|32` is accepted and encodes as USER1|0 (p14).
- `.hex` layout: MREG (always 128 words) at 0x0000, CREG at 0x0800, SFR at 0x1000, program at 0x1800. Each
  region is followed by a little-endian 16-bit sum of its bytes. Records hold 64 bytes, in upper case, with LF
  line endings. SFR word packing is documented in `src/hex/image.ts`.
- `TAPLVL` = 0x0001, although it is not in the IS reserved-word list.

## Still UNVERIFIED

| Fact                                                                   | Where                            | Settled by                 |
| ---------------------------------------------------------------------- | -------------------------------- | -------------------------- |
| INSCLK cost per instruction, and the budget at rates other than 48 kHz | `chip/limits.ts`                 | Steve / Experimental Noize |
| Emulator choices the IS leaves open (rounding, saturation, ACC64 life) | `emulator.ts`, `emu/log2exp2.ts` | hardware captures / Steve  |
| PITCH behaviour (application note "Pitch Shifting in FXCore" missing)  | `emulator.ts` (refused)          | the application note       |
| Bitwise ops on values beyond 32 bits (we do not wrap)                  | `asm/expr.ts`                    | a probe                    |
| Presets through symbols defined from expressions (`.equ k 4/2`)        | `asm/encoder.ts`                 | a probe                    |

## IS v1.2 errata noticed

- ADDSI's "Use:" line says ADDS (p.15). MACHID's says MACID (p.20).
- The WRDLD example leaves out the register (p.28).
- "CREGN" is used but never defined in the notation table.
- TAPLVL is accepted by the assembler but is not in the reserved-word list (pp.41–43).
