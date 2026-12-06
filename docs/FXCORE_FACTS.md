# FXCore facts (verified)

Facts restated in our own words from the official **FXCore datasheet, FXCore_DS_V1 (©2020 Experimental Noize)**,
kept locally at `docs/reference/FXCore-datasheet-V1.pdf`. Page numbers refer to that file. Anything not listed
here is still `UNVERIFIED`. A1 mirrors these in `packages/fxcore-core` with `verified: true, source: "DS_V1 p.N"`.

## Limits

| Fact                          | Value                                                                                                                                              | Page   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Program slots in FLASH        | 16, selected by PGM0–3 pins (binary)                                                                                                               | 1, 6–7 |
| Instruction slots per program | up to 1024                                                                                                                                         | 7      |
| **Execution budget**          | ≈3500 INSCLKs per sample at 48 kHz (more at lower rates); instructions take ≥1 INSCLK; the official assembler reports usage and errors if exceeded | 7      |
| Core registers (CREGs)        | R0–R15 general use (R15 doubles as PARAM0 for some extended ops), plus ACC32 and read-only FLAGS                                                   | 10     |
| Memory registers (MREGs)      | 128 × 32-bit, MR0–MR127; must be moved to CREGs to operate on; usable as lookup table by indirect access                                           | 9, 11  |
| Delay memory                  | 32K × 16-bit words (32768), circular; 1 s at 32 kHz                                                                                                | 1, 12  |
| Sine/cos LFOs                 | 4 (LFO0–3), designed for 0–20 Hz                                                                                                                   | 13–14  |
| Ramp generators               | 2 (RAMP0–1)                                                                                                                                        | 13     |
| Pots                          | 6, 12-bit ADC, sampled ≈2 kHz                                                                                                                      | 1, 22  |
| Switches                      | 5 (SW0–4) + tap + enable/bypass                                                                                                                    | 1      |
| User outputs                  | 2 (USER0/1), written with the SET instruction, 10 mA max                                                                                           | 20     |
| Audio I/O                     | 2 I2S interfaces = 4 in (IN0–3) / 4 out (OUT0–3), full 32 bits per channel                                                                         | 16     |
| Sample rate                   | master: 12/24/32/48 kHz (12.288 MHz clock) or 11.025/22.05/29.4/44.1 kHz (11.2896 MHz) via PLL pins; slave: up to 96 kHz                           | 5, 16  |
| I2C address                   | set by pins I2CA0–6; avoid 0x00–0x07 and 0x78–0x7F. **0x30 is not stated in the datasheet**                                                        | 8      |
| FLASH endurance               | ≈10,000 erase/write cycles (estimate). Develop by loading to RAM, not flashing                                                                     | 5      |

## Number formats

- CREGs, MREGs, LFO outputs, IN/OUT: 32-bit. LFO sin/cos read as −1.0…+1.0 → **S.31** (p.13).
- ALU multiply: 32×32, top 32 bits kept, result in ACC32 (p.10).
- MAC: 64-bit accumulator ACC64 (readable as ACC64U/ACC64L). Mode 1: S.31 × S.31 → **S.63**. Mode 2: multiplicand
  shifted right 3 → **S3.60**, headroom to ±8.0 (p.10).
- Delay memory stores the **top 16 bits of ACC32** (p.10) → 16-bit words.
- POTn raw value sits in bits 30..19 (12 bits); bit 31 and bits 18..0 read as 0 → a positive S.31 value in [0, 1) (p.21).
- POTn_K: 5-bit smoothing shift. Smoothing: `smth += (raw − smth) >> K`, each sample (p.22).
- Both saturating and non-saturating math exist (p.1); which instructions do which is in the instruction-set doc.

## Register encodings (5-bit CREG field, p.10)

R0–R15 = 0b00000–0b01111, ACC32 = 0b10000, FLAGS = 0b10001 (read-only).

## SFR numbers (from block diagrams)

| SFR           | #     | Access | SFR                 | #             | Access |
| ------------- | ----- | ------ | ------------------- | ------------- | ------ |
| IN0–IN3       | 0–3   | R      | POT0_SMTH–POT5_SMTH | 22–27         | R      |
| OUT0–OUT3     | 4–7   | W      | LFO0_F–LFO3_F       | 28–31         | R/W    |
| PIN           | 8     | R      | RAMP0_F, RAMP1_F    | 32, 33        | R/W    |
| SWITCH        | 9     | R      | LFOn_S / LFOn_C     | 34+2n / 35+2n | R      |
| POT0_K–POT5_K | 10–15 | R/W    | RAMP0_R, RAMP1_R    | 42, 43        | R      |
| POT0–POT5     | 16–21 | R      | MAXTEMPO, TAPTEMPO  | 44, 45        | R/W, R |

Numbers **not** given in the datasheet: NOISE, SAMPLECNT, BOOTSTAT, PRGDBRLD, OFLORLD, TAPSTKRLD, TAPDBRLD,
SWDBRLD. The `.sreg`-only SFRs (PRGDBRLD, OFLORLD, TAPSTKRLD, TAPDBRLD, SWDBRLD) can only be set in the program
header, not by the program.

## Bit fields

- **FLAGS** (p.11): 0 TAPDB (0 = pressed), 1 TAPPE, 2 TAPRE, 3 NEWTT, 4 TAPSTKY, 5 TB2nTB1, 6–7 reserved,
  8–11 IN0–3 clip, 12–15 OUT0–3 overflow (within 0.5 dB of full scale).
- **PIN** (p.19): 0–4 SW0–4 raw, 5 ENABLE, 6 TAP. Unconnected switch reads 1 (pull-up).
- **SWITCH** (p.19): 0–4 SWnDB, 5–9 SWnRE (one-sample release pulse), 10–14 SWnPE (one-sample press pulse), 15 ENABLEDB.
- **BOOTSTAT** (p.12): 0–1 PLL range pins, 2 master mode, 3–9 I2C address pins, 16–31 PRn = slot n holds a program.
  The assembler's masks are 16-bit, so PR bits must be built by loading and shifting.

## Behaviour

- Program counter resets to 0 each sample; jumps only skip forward (p.8).
- Delay addressing: the instruction address is added to a counter that decrements every sample; some instructions
  (RDDELX) take a CREG pointer, others (RDDIRX) also skip the counter (p.8–9). LFOs can be added in the address unit.
- On program load: delay memory cleared, presets loaded, output muted. An empty or bad slot leaves outputs muted until
  another program is selected (p.7).
- LFO/RAMP/POT/PIN/SWITCH SFRs update once per sample and stay constant during the program (pp.14, 19, 22).
- Tap tempo block handles debounce and counting; TAPTEMPO = samples between taps (p.17).

## Coefficient formulas (p.13–14)

- LFOn_F = (2³¹ − 1) · 2π·F / Fs
- RAMPn_F as a plain ramp = (f / Fs) · 2³²
- Pitch up by N octaves with delay length L ∈ {512, 1024, 2048, 4096}: C = −2²³ · (2ᴺ − 1) · (512 / L)
- Pitch down: C = 2²³ · (1 − 1/2ᴺ) · (512 / L)
- In CHR, the LFO is rescaled to 0…1 and multiplied by the delay length (chorus from the head of the line).

## Still missing

1. **INSCLK cost per instruction** — in no document we have; the official 2026.1 assembler doesn't compute it either.
2. **Application note AN-4 "Using the Tap Tempo"** (nice to have; the IS has a tap-tempo section).

# Programming protocol (verified)

Source: **"Communicating with the FXCore" (FXCore_comm, 18 Oct 2022)**, kept locally at
`docs/reference/Communicating-with-the-FXCore.pdf`, plus the official tools bundle 2026.1
(`docs/reference/official-tools-2026.1/`). Restated in our own words.

## Modes and states

- **RUN** (normal: runs the slot chosen by the PGM pins) and **PROG** (load presets + program, then run from
  RAM or write to a flash slot).
- Wait **≥16384 sample periods** after power-up before any I2C traffic; the chip ignores I2C while its CODEC
  settles, and talking to it early can leave it in an unknown state.
- PROG states: **STATE0** idle → **STATE1** after any register transfer → **STATE2** after the program
  transfer. The program must be sent last. From STATE2 only EXEC_FROM_RAM, WRITE_PRG or RETURN_0 are allowed.
  After a run _or_ a write, data must be resent to do the other.
- Unsent presets fall back to defaults for SFRs and 0 for CREGs and MREGs.

## Commands (2–3 bytes, sent in the order listed, one I2C transaction each)

| Command       | Bytes                          | Allowed in                                          |
| ------------- | ------------------------------ | --------------------------------------------------- |
| ENTER_PRG     | A5 5A <addr>                   | RUN                                                 |
| XFER_CREG     | 01 0F                          | S0, S1                                              |
| XFER_SFR      | 02 0B                          | S0, S1                                              |
| XFER_CREG_SFR | 03 1B                          | S0, S1 (CREGs then SFRs, one checksum)              |
| XFER_MREG     | 04 <N−1>                       | S0, S1 (MREGs 0..N−1, contiguous from 0)            |
| XFER_PRG      | 0x0800 + (count−1), big-endian | S0, S1                                              |
| WRITE_PRG     | 0C 0<slot>                     | S2 — then wait ≥100 ms (official tool waits 200 ms) |
| EXEC_FROM_RAM | 0D 00                          | S2 — ended with RETURN_0                            |
| RETURN_0      | 0E 00                          | S1, S2                                              |
| EXIT_PRG      | 5A A5                          | S0                                                  |

- Data goes in the transaction after its command, **little-endian**, followed by a **2-byte little-endian
  checksum = sum of all data bytes**.
- SFR block: 12 × 32-bit words (48 bytes; the document's "50 bytes" includes the 2-byte checksum).
  **Verified against the official assembler** (golden files + probe program, see below):
  word 0 = POT0_K in bits 4:0 … POT5_K in bits 29:25 (default 10 each = 0x14A5294A); words 1–4 = LFO0–3_F;
  5–6 = RAMP0–1_F; 7 = MAXTEMPO (default 32767); 8 = starting TAPTEMPO;
  **9 = TAPDBRLD<31:16> : TAPSTKRLD<15:0>; 10 = PRGDBRLD<31:16> : SWDBRLD<15:0>; 11 = OFLRLD in bits 15:0**
  (defaults 480 / 36000, 2400 / 480, 960). The document writes words 9–11 low-half-first, the opposite of word 0;
  the official output wins. Position of the USR0/USR1 bits in word 11: **UNVERIFIED** (not settable via `.sreg`).
- **No read-back:** flash cannot be read for security. A write is verified by the chip's checksum compare
  (status byte 1 = 0x00), and the **slot occupancy bitmap** in the status word gives the slot map.

## Status word (12-byte read, in any state except while EXEC_FROM_RAM runs)

Byte 0 transfer flags (bit4 program, bit3 any preset, bit2 MREG, bit1 SFR, bit0 CREG). Byte 1 result:
00 ok, 80 checksum mismatch, FC not allowed in state, FD out of range, FE length error, FF unknown,
4X program-transfer error, 1F/2F/3F flash erase error, 1X–3X flash write error. Bytes 2–3 last command.
Bytes 4–5 slot bitmap. Bytes 6–7 device ID. Bytes 8–11 serial number.

## Official tools (2026.1)

- `FXCoreCmdAsm` is a portable .NET 8 program. It **runs on Linux** via `dotnet FXCoreCmdAsm.dll` and also
  is documented (`-h`) to drive the dev board / ICP over USB HID (HidSharp): `-a` hex, `-c` C arrays, `-r`/`-re` run from RAM, `-ee`
  exit RAM run, `-p n` assemble + program slot, `-x n` program a hex file, `-i 0x..` I2C address
  (**default 0x30**, also the dev board's factory setting), `-s` serial number.
- **`.hex` layout — verified on all 20 golden files (80 region checks, 0 failures):** Intel HEX, record
  types 00/01 only, 64-byte records, four regions at fixed addresses, each = data followed by a little-endian
  16-bit sum of its data bytes:

  | Address | Region       | Data bytes                              |
  | ------- | ------------ | --------------------------------------- |
  | 0x0000  | MREG presets | always all 128 × 4 = 512                |
  | 0x0800  | CREG presets | 16 × 4 = 64                             |
  | 0x1000  | SFR presets  | 12 × 4 = 48                             |
  | 0x1800  | Program      | instructions × 4 (only the used length) |

  All words little-endian. The four checksums equal the listing's CREG/MREG/SFR/Program checksums, and the
  program words equal the listing's words in order.

- `.sreg` values are converted as **truncate(value × (2³¹ − 1))**. Verified with a probe: k/(2³¹−1) gives k−1
  for some k because of floating-point error, and (k + 0.5)/(2³¹−1) gives k. Negative values: untested.
- The `.lst` contains a timestamp ("End assemble at …"), so it is not byte-deterministic; compare `.hex` only.
- The USB flags (`-r`, `-re`, `-ee`, `-p`, `-x`, `-s`) are listed by `-h`, but **untested**: no hardware here,
  and HID access on Linux/macOS via HidSharp is unproven.
- The listing says **"Estimated core usage: NOT IMPLEMENTED YET"**: even the official tool doesn't report
  per-instruction clock costs.

## Cross-check: Instruction Set v1.2 vs official assembler output

Every fixed 0/1 bit in the IS `Encoding:` lines was compared with the words the official assembler emitted
for all 20 golden programs: 2,031 instructions, 54 distinct mnemonics, **0 mismatches**. The other 18
mnemonics in the IS do not appear in the examples and are checked only against the document; A1 adds probe
programs for them.
