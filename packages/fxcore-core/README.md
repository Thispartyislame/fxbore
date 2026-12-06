# @fxstudio/fxcore-core

A1's package: the FXCore ISA model, assembler, encoder, emulator and allocator. Pure TypeScript with no
DOM or Node APIs in `src/`.

## Status

| Part                                                               | State                                                            |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Lexer, parser, expression evaluator, symbol table (`src/asm`)      | works; every `Complete_FXC` example parses with zero diagnostics |
| Datasheet facts (`src/chip/datasheet.ts`, `src/chip/limits.ts`)    | verified against DS_V1, page cited per fact                      |
| ISA table (`src/isa`)                                              | mnemonic names and operand counts only, `encoding: null`         |
| Intel HEX reader/writer (`src/hex`)                                | works (generic format only)                                      |
| Golden harness (`src/golden`, `test/golden.test.ts`)               | plumbing works; parity cases are `todo` until the encoder exists |
| `toolchain.assemble`                                               | returns source diagnostics + `ASM_ENCODER_UNAVAILABLE`, no image |
| `toolchain.toHex` / `fromHex` / `disassemble`, `compile`, emulator | stubs that throw or return a clear diagnostic                    |

Tests that need the local reference material read `FXCORE_REFERENCE_DIR` (default
`/home/user/docs/reference`) and skip with a message when it is missing.

## Verified facts (FXCore datasheet, DS_V1)

Instruction slots 1024 (p.7); about 3500 INSCLKs per sample at 48 kHz (p.7); CREGs R0–R15 + ACC32 + FLAGS with
5-bit encodings 0–15, 16, 17 (p.10); 128 MREGs (p.11); 32768 × 16-bit delay words (p.1, p.12); 4 sine/cos LFOs,
2 ramps (p.13); 6 pots (p.21); 5 switches (p.18); 2 user outputs (p.20); 16 program slots (p.7); SFR numbers 0–45
(pp.13, 15, 17, 18, 21); bit fields of FLAGS (p.11), BOOTSTAT (p.12), PIN and SWITCH (p.19); formats S.31, S.63,
S3.60 (p.10, p.13); LFO, ramp and pitch-shift coefficient formulas (pp.13–14); pot raw bits 30..19, 5-bit
POTn_K smoothing (pp.21–22).

## UNVERIFIED facts and the document that would settle each

| #   | Fact / assumption                                                                                                                                     | Where it lives                    | Resolved by                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------ |
| 1   | Every opcode, instruction encoding and operand field                                                                                                  | `isa/table.ts` (`encoding: null`) | FXCore Instruction Set document            |
| 2   | Operand count per mnemonic (observed from examples) and operand kinds (all `unknown`)                                                                 | `isa/table.ts`                    | FXCore Instruction Set document            |
| 3   | INSCLK cost per instruction; saturation and rounding behaviour                                                                                        | not modelled                      | FXCore Instruction Set document            |
| 4   | INSCLK budget at rates other than 48 kHz (we scale 3500 × 48000 / rate)                                                                               | `chip/limits.ts`                  | Instruction Set doc or Steve               |
| 5   | Operator precedence and associativity (`\|` < `&` < shifts < `+ -` < `* /` < unary < `^`), `^` = power                                                | `asm/expr.ts`                     | Assembler user guide (expression grammar)  |
| 6   | Bitwise ops truncate toward zero on unbounded integers (no 32-bit wrap)                                                                               | `asm/expr.ts`                     | Assembler user guide                       |
| 7   | `round()` rounds half away from zero; function list is only `pi`, `tan`, `round`                                                                      | `asm/expr.ts`                     | Assembler user guide                       |
| 8   | Names, mnemonics and directives are case-insensitive                                                                                                  | `asm/parser.ts`                   | Assembler user guide                       |
| 9   | Optional comma between a directive's name and value; label may share a line with an instruction                                                       | `asm/parser.ts`                   | Assembler user guide                       |
| 10  | Binary `0b…` and exponent `1e-3` literals accepted (not seen in examples)                                                                             | `asm/lexer.ts`                    | Assembler user guide                       |
| 11  | Meaning of `name#` (end of `.mem` block?) and `name!` (its length?)                                                                                   | `asm/ast.ts`                      | Assembler user guide / Instruction Set doc |
| 12  | Directive set is only `.rn .equ .mem .sreg .creg .mreg`                                                                                               | `asm/parser.ts`                   | Assembler user guide                       |
| 13  | Assembler constants seen in examples but not in the datasheet: `taplvl`, `user0/1`, `lfo0/1`, `rmp0/1`, `sin`, `cos`, `neg`, `l4096` (values unknown) | `asm/names.ts`                    | Instruction Set doc / assembler guide      |
| 14  | How `.equ`/preset values (engineering numbers) are converted and rounded into register bits                                                           | not implemented                   | Assembler user guide (header packing)      |
| 15  | Delay-memory allocation order for `.mem` blocks                                                                                                       | not implemented                   | Assembler user guide                       |
| 16  | `.hex` layout: sections, addresses, record length, line endings FXCore Asm writes                                                                     | `hex/intelHex.ts` is generic only | Communicating with the FXCore + golden hex |
| 17  | Names `ACC64U`/`ACC64L` for the two halves of ACC64 (datasheet only says it is addressable as two regs)                                               | not recognised                    | FXCore Instruction Set document            |
| 18  | SFR numbers of NOISE, SAMPLECNT, BOOTSTAT and the `.sreg`-only reload registers                                                                       | `chip/datasheet.ts` (`null`)      | FXCore Instruction Set document            |
| 19  | Whether `multri` (and other immediates) accept values ≥ 1.0; examples only use values below 1                                                         | not checked                       | FXCore Instruction Set document            |
