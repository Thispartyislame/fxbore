# @fxstudio/fxcore-core

A1's package: the FXCore ISA model, assembler, encoder, disassembler, `.hex` container, emulator and
allocator. Pure TypeScript with no DOM or Node APIs in `src/`.

## Status

| Part                                                     | State                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Lexer, parser, expressions, symbols (`src/asm`)          | matches the official assembler on all golden files and probes                                                      |
| ISA table (`src/isa`)                                    | 72 instructions with opcode, operand kinds and fields (IS v1.2), all verified                                      |
| Encoder, `toolchain.assemble`                            | words, listing, presets, four image sections, digest                                                               |
| `.hex` container (`src/hex/image.ts`), `toHex`/`fromHex` | byte-identical to FXCoreCmdAsm 2026.1: **20/20 golden files, 18/18 probe outputs**; 16/16 rejected probes rejected |
| Disassembler, `toolchain.disassemble`                    | round-trips random words of all 72 instructions                                                                    |
| `compile`, emulator                                      | stubs (clock cost per instruction is still unknown)                                                                |

Tests that need local reference material read `FXCORE_REFERENCE_DIR` (default `/home/user/docs/reference`)
and skip with a message when it is missing. `test/golden.test.ts` compares the official examples;
`test/probes.test.ts` runs our own probe programs in `test/probes/`. Their official outputs stay in
`$FXCORE_REFERENCE_DIR/probes` (not committed, ADR-004). A probe whose first line says `official: error` was
rejected by the official assembler, and ours must reject it too.

## Rules confirmed by golden files or probes

- Instruction word: opcode byte in bits 31:24, R field 23:16, M field 15:0 (IS v1.2 p.10).
- Jump OFFSET = target − pc − 1. Jumping to a label after the last instruction is an error (e02).
- S.15/S.7 fields: `floor(trunc(v·(2³¹−1)) / 2^(31−N))`. Accepted range −1.0 … 1 − 2⁻³¹, so 1.0 is an error
  (p02, p11, p15, e04, e06, e10, e14).
- Integer fields: a decimal literal such as `1.7` is an error (e01), but a computed value is truncated
  (`0.1*32767` → 0x0CCC, `-7/2` → −3) (p13). Imm16 takes −32768…65535 (e11).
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

| Fact                                                                   | Where            | Settled by                 |
| ---------------------------------------------------------------------- | ---------------- | -------------------------- |
| INSCLK cost per instruction, and the budget at rates other than 48 kHz | `chip/limits.ts` | Steve / Experimental Noize |
| Bitwise ops on values beyond 32 bits (we do not wrap)                  | `asm/expr.ts`    | a probe                    |
| Presets through symbols defined from expressions (`.equ k 4/2`)        | `asm/encoder.ts` | a probe                    |
| Whether `1.0` written in an integer field is an error                  | `asm/encoder.ts` | a probe                    |

## IS v1.2 errata noticed

- ADDSI's "Use:" line says ADDS (p.15). MACHID's says MACID (p.20).
- The WRDLD example leaves out the register (p.28).
- "CREGN" is used but never defined in the notation table.
- TAPLVL is accepted by the assembler but is not in the reserved-word list (pp.41–43).
