# Every setting on a pot or a switch

Steve asked for every control on a patch to be controllable by a pot or a switch. This page records, for each block setting, how it follows a control at runtime: the method, the cost and the accuracy. It also records which settings stay fixed and why. The code lives in `src/shared/bound.ts` and in each block's `codegen.ts`.

Sources: "FX Core Instruction Set" v1.2 (**IS**) and the FXCore datasheet DS_V1 (**DS**), cited by page. Measurements come from the emulator, through the real lower → compile → assemble → run path, in `packages/graph/test/audio/bindable-*.test.ts`. The emulator follows IS v1.2; hardware parity is UNVERIFIED.

## How a bound setting reaches the code

Lowering turns a binding (pot, switch, LFO, tap or wire) into a register. It applies the binding's range, curve, smoothing and invert first, and then hands codegen a **normalized** value (`normalizeBound`):

| Setting kind                                                 | Register holds                       | Notes                                                                                                               |
| ------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Number (Hz, ms, %, ratio, …)                                 | value / max(\|min\|, \|max\|)        | % is value / 100                                                                                                    |
| dB, cut-only (levels, thresholds)                            | the ratio 10^(dB/20), kept below 1.0 | A register can't hold more than 1.0 (S.31). Every such setting stops at 0 dB; `BOUND_GAIN_CAPPED` is a safety net   |
| dB "level" (boosts: Gain, Drive, Makeup, Sensitivity, Shelf) | dB / max(\|min\|, \|max\|), −1..1    | Codegen turns it into a gain with EXP2 (IS p.21), so boosts above 0 dB work. The list is kept with `boundAsDbLevel` |
| Choice (enum, bool)                                          | option index / (N − 1)               | A **pot** picks among N equal zones, with hysteresis. A **switch** binding gives two option indices (off, on)       |

For a number, a switch gives two engineering values (`{kind:'switch', off, on}`). For a choice, it gives two option indices. DS p.18–19: each SWx input is a single bit, so one switch picks between two options. Three or more need a pot, or two switches feeding a Math block.

**Switches are eased (ADR-030).** A switch jumps, so lowering eases every number setting a switch drives (a switch binding or a Switch block's output) over 5 ms, and a choice on a switch fades the block's audio outputs through a ~7 ms dip while the new choice is taken (the phaser's Speed range is exempt). "Bit-exact" below means, for a choice on a switch, within 3e-8 once the fade has settled; a number on a switch reaches the fixed value after the ease.

## Approaches

- **(a) Linear.** The value already enters the code linearly (MULTRR, IS p.20, instead of MULTRI, IS p.21). This is exact apart from the last bit.
- **(b) Runtime approximation** of a nonlinear mapping:
  - **LOG2/EXP2 (IS p.21)** cover time constants, ratios, Q and dB:
    - `emitTimeStep` gives k ≈ 1/(N + ½), within 0.02% of 1 − e^(−1/N).
    - 1/R and 1/(2Q) come from LOG2, NEG and EXP2.
    - `emitDbGain` gives 10^(dB/20).
    - EXP2 needs a negative S5.26 input. `EXP2_GUARD` (2^−15) keeps it negative and costs −0.006 dB.
    - The exact rounding of LOG2/EXP2 is UNVERIFIED (STATUS Q3). The emulator models it exactly.
  - **Fitted polynomials** (`planScaledPoly` / `emitScaledPoly`) are used for filter coefficients that are a tan() of the frequency:
    - fn(x) ≈ x·P(x), degree 2–3, fitted at build time for the program's sample rate on Chebyshev nodes;
    - scaled by a power of two to stay inside S.15;
    - Horner form with MULTRI, ADDSI and MULTRR, then SLS or SRA (IS p.21, 15, 20, 16, 17).
- **(c) Choices.**
  - `emitZones` gives each zone boundary a Schmitt-trigger mask register. The hysteresis is 1/64 of the travel, so a pot resting on a boundary doesn't flicker. It costs 5 instructions per boundary (SR, SUBS, ADDSI, SRA, CPY_CC; IS p.17, 15, 23).
  - Every option is computed every sample.
  - `emitPick` / `emitChoose` select one option bit-exactly with XOR/AND/XOR (IS p.31, 30), with no jumps, so the cycle count never changes.
- **(d) Impossible at runtime.** See the end of this page.

## Per setting (settings that became bindable on this branch)

"Cost" is the change against the same block with that setting fixed. The full bound and unbound cost of each block is in the next section.

| Block · setting                    | Approach                                                                                                | Cost                                                                | Accuracy (emulated)                                                                                                                                | Notes                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Gain · Amount                      | (b) dB level (dB / 60), `emitDbGain`: EXP2, MULTRR, SLS 2                                               | +4 (2 → 6)                                                          | 1 kHz at −20 dBFS, Pot 1 at 0 / ¼ / ½ / ¾ / 1: −60.000 / −42.003 / −24.005 / −6.025 / +11.972 dB vs −60.000 / −42.000 / −24.000 / −6.018 / +11.982 | was cut-only (−60…0 dB) on a control before                                    |
| Compressor · Threshold             | (b) a ratio register taken to log2 with LOG2 (IS p.21)                                                  | +2 instr, +1 reg                                                    | exact up to LOG2 rounding                                                                                                                          |                                                                                |
| Compressor · Ratio                 | (b) 1/R with LOG2/NEG/EXP2                                                                              | +6                                                                  | −6 dB in → −6.01 / −18.66 / −19.29 dB out at Ratio 1 / 10.5 / 20                                                                                   |                                                                                |
| Compressor · Attack, Release       | (b) `emitTimeStep`                                                                                      | +6…9 (a fixed Release beside a bound Attack moves to a preset MREG) | 1/(N+½) vs 1−e^(−1/N): <0.02%                                                                                                                      |                                                                                |
| Compressor · Makeup                | (b) dB level folded into the exponent                                                                   | +2                                                                  | 0 / +11.99 / +23.98 dB at pot 0 / ½ / 1                                                                                                            |                                                                                |
| Envelope · Attack, Release         | (b) `emitTimeStep` (shared detector)                                                                    | +6…9                                                                | see tests                                                                                                                                          |                                                                                |
| Envelope · Sensitivity             | (b) dB level, EXP2                                                                                      | +3                                                                  | 0 / 15.00 / 29.99 dB above pot 0                                                                                                                   |                                                                                |
| Drive · Drive                      | (b) dB level, EXP2, SLS 6                                                                               | +3                                                                  | −2.48 / 15.51 / 33.49 dB vs model −2.48 / 15.52 / 33.51                                                                                            | small-signal gain                                                              |
| Hard Clip · Drive                  | (b) same                                                                                                | +3                                                                  | −9.01 / 10.99 / 30.98 vs −9.00 / 11.00 / 30.99 dB                                                                                                  |                                                                                |
| Asymmetric · Drive                 | (b) same                                                                                                | +3                                                                  | −3.05 / 11.95 / 26.94 vs −3.04 / 11.96 / 26.95 dB                                                                                                  |                                                                                |
| Asymmetric · Asymmetry             | (a)+(b) bias term worked out at runtime                                                                 | +5, +1 reg                                                          | 2nd harmonic −143 / −16.4 / −11.1 dB at 0 / 25 / 50%                                                                                               |                                                                                |
| Gate · Release                     | (b) `emitTimeStep`, g − g·step                                                                          | +5                                                                  | level 100 ms after the drop: −116.7 / −5.8 / −0.3 dB at 5 / 105 / 2000 ms                                                                          |                                                                                |
| DC Blocker · Cutoff                | (b) fitted quadratic                                                                                    | +7, +1                                                              | 0.003–0.014% in frequency                                                                                                                          | constant k is S.15-rounded; the bound path is finer                            |
| Tilt · Pivot                       | (b) fitted cubic                                                                                        | +8, +1                                                              | 0.02–0.06%                                                                                                                                         |                                                                                |
| Shelf · Corner                     | (b) fitted cubic, k − 1 form                                                                            | +11, +1                                                             | 0.12% at 48 kHz, 0.32% at 32 kHz, 0.7% at 24 kHz                                                                                                   |                                                                                |
| Shelf · Type                       | (c) 2 zones, pick lows/highs                                                                            | +11, +3                                                             | bit-exact                                                                                                                                          | switch off = low, on = high                                                    |
| Shelf · Boost/Cut                  | (b) dB level: (G − 1)/4 by EXP2, quarter-scale form                                                     | +5, +1                                                              | 40 Hz: −13.14 / −1.48 / +11.91 dB at pot 0 / ½ / 1 (−15…+12 range)                                                                                 | was cut-only on a control before                                               |
| Tone Filter · Type                 | (c) 2 zones                                                                                             | +10, +1                                                             | bit-exact                                                                                                                                          |                                                                                |
| Resonant Filter · Resonance        | (b) 1/(2Q) by LOG2/NEG/EXP2; headroom fixed for Q = 10                                                  | +8, +2                                                              | peak −6.02 / 14.41 / 20.01 dB vs 20 log Q −6.02 / 14.40 / 20.00                                                                                    |                                                                                |
| Resonant Filter · Type             | (c) 4 zones, tree of picks                                                                              | +31, +5                                                             | bit-exact                                                                                                                                          |                                                                                |
| Chorus / Vibrato / Flanger · Depth | (a) CHR depth in R15[30:16] (IS p.37) from MULTRI, ADDSI ½ sample, SR 17, SL 16, CPY_CC                 | +4                                                                  | rounded to the nearest sample, as a fixed depth is; bit-identical to the fixed depth at every tested pot and switch position                       | the line is sized for the largest depth                                        |
| Phaser · Stages                    | (c) 4 zones (pot in quarters); all 8 stages run, taps after 2/4/6/8                                     | +38, +6, +4 MREG                                                    | bit-exact (pot quarters → 2/4/6/8, switch off 4 / on 8)                                                                                            | the feedback follows the chosen chain; was 3 zones, 6 stages, +24, +5, +2 MREG |
| Phaser · Speed range               | (c) 2 zones; fixed Speed: two preset LFO values picked (AND, XOR); Speed on a control: ANDI 2 then SRAR | +8, +3 (fixed Speed); +8, +1 (Speed on a control)                   | bit-exact, except Fast from power-up with a fixed Speed: the LFO's first step is the Normal one (2.0e−4 rad offset at 0.5 Hz)                      | Fast = ×4; 5 Hz × 4 = 20 Hz, the top of the LFO design range (DS p.13–14)      |
| Tremolo · Shape                    | (c) 2 zones; square and sine terms both computed, one picked                                            | +13, +2 against Smooth (+15 with Depth on a control)                | bit-exact                                                                                                                                          | Square = LFO sign (SRA 31) ANDed with the input                                |
| Multi-Tap · Fade                   | (a) f, f², f³ by MULTRR                                                                                 | +2…4, +1…2                                                          | echo levels match fⁱ within 0.001                                                                                                                  |                                                                                |
| Multi-Tap · Echoes                 | (c) 3 zones; each count's sum built, one picked                                                         | +40, +4                                                             | bit-exact                                                                                                                                          | the longest tap and feedback are shared                                        |
| Reverb · Tone                      | (a) fraction bits by SR 16, ORed into each comb read (IS p.30, 38)                                      | +2, +1                                                              | within 1/65536 of the fixed fraction                                                                                                               |                                                                                |
| Pan · Flip left / right            | (c) 2 zones; inverted, then flipped back ((−x XOR m) − m)                                               | +8 per side; +1 mask each, +1 shared temporary                      | last S.15 bit of the gain (1.5e−5)                                                                                                                 |                                                                                |
| LFO · Phase                        | (c) both outputs read, one picked                                                                       | +9, +2                                                              | bit-exact                                                                                                                                          |                                                                                |
| LED · Turn-on point                | (a) SUBS sig, thr in place of ADDSI; 1/64 hysteresis below the point (Schmitt register, as emitZones)   | +1…2, +1 (hysteresis)                                               | exact; once on, off again only 1/64 below the point (a knob jiggling one 12-bit step on the point: 159 flips in 8000 samples before, 0–1 after)    |                                                                                |
| LED · Mode                         | (c) both modes run, one picked                                                                          | +10, +2 against tap mode (27 / 5)                                   | bit-exact; the tap counter keeps time while following                                                                                              |                                                                                |

Gain · Amount was bindable before, but only from −60 to 0 dB, as a ratio; it now covers −60…+12 dB like the boosts (Steve: "Let Gain boost on a pot too"). The other settings that were already bindable are not repeated here: Mixer, Pan, Delay, Comb, All-pass, Ping-pong, Tremolo, LFO speed, the filter cutoffs and the metal blocks. The one-pole and SVF cutoffs use the earlier straight-line mapping, which is exact only at the two ends of the range. A fitted curve, as for the shelf, is a possible follow-up.

## LED follow mode: hysteresis at the turn-on point (Steve: "Fix all issues")

Follow mode lit the light while Signal ≥ Turn-on point with a single compare, so a control resting on the point flickered with the smallest noise. Measured in `led-audio.test.ts` with a pot jiggling one 12-bit step (DS p.21–22) either side of 50% every 50 samples for 8000 samples: 159 on/off changes before, for a fixed point, a point on Pot 2, and a fixed Signal against a point on a pot; after: 1, 1 and 0. Now a persistent register holds the light's state (all ones while dark, preset all ones so it starts dark), and the compare moves by 1/64 of the range while lit, the Schmitt trigger of the choice zones (ADR-019): SR dark, 7 gives 1/64 (less one LSB) while dark; SUBS/ADDSI as before; SRA 31 and CPY_CC store the new state (IS p.17, p.15, p.23). The light still comes on exactly at the point and goes off once the Signal is 1/64 below it (on at 50.0%, still on at 49%, off at 48.4%). A 2 Hz LFO at an 80% point is on 30.1% of the time (29.5% without hysteresis). Cost: +4 instructions and +1 core register with Signal on a control (+5 with both on controls or a fixed Signal against a controlled point); a fixed Signal and point is unchanged and byte-identical.

## Tap tempo: faster taps are faster (ADR-023; Steve: "Make tap work correctly. Goes fast as you tap faster.")

P is the time between the last two taps. TAPTEMPO (SFR 45, read only) holds it in samples (IS p.41, p.48; DS p.17, block 11).

- **A rate (Hz) makes one cycle per tap:** 1/P, clamped to the setting's range. Tap faster and it speeds up.
- **A time (ms) is P exactly,** clamped to the setting's range. Tap faster and the echoes come quicker.
- **An LED in tap mode blinks once per tap.**
- The same holds on every path that turns taps into a setting:
  - a **Tap binding** (lowering adds a hidden Tap Tempo, `node#param`);
  - a **Tap Tempo block wired** into a time or rate setting (the lowering sees `control.tap` at the wire's source and the destination's unit);
  - the LED's own tap mode.
- **Other settings** (%, dB, choices) keep the old mapping: the Tap Tempo's 0..1 output (P / Longest time) spread over the binding's range, with its curve and invert. So for these, slower taps move the setting up.
- **Curve and invert are ignored** on a time or rate, because the result is fixed by the taps. The binding editor (A3) still shows them.
- **Before any taps,** a time sits at its shortest and a rate at its slowest.
- **Before this change,** a time was lo + (R − lo) · P/R, with lo the setting's minimum and R the Longest time. A 20 ms comb came out 20.6 ms, and a 2000 ms Release ran at 0.985 of the tap. A rate went the same way: slower taps made it faster.

**How (instructions cited to IS v1.2):**

| Path                    | Code                                                                                                                                                                                                                           | Cost                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Tap Tempo block         | CPY_CS TAPTEMPO (p.24); SLS by a shift so the Longest time fits (p.16); MULTRI by 2^(31−shift)/D (p.21)                                                                                                                        | 5 / 1, unchanged; same bytes for D ≤ 32768 samples                       |
| Time (ms)               | MULTRI F then SRA or SLS (p.21, p.17, p.16) for value = P · 1000 / fs / scale; lower clamp max(x, lo) with 4 saturating ADDSIs (p.15); upper clamp ADDSI (1 − hi), ADDSI −(1 − hi) (p.15)                                      | up to 7 instructions, 1 register                                         |
| Rate (Hz)               | 0 → slowest (ADDI, SRA, SR, OR; p.14, p.17, p.31); LOG2, NEG (p.21); optional lower clamp; upper clamp ADDSI; ADDSI/ADDI to add log2(fs · scale…) exactly to 1 LSB (p.15, p.14); EXP2 (p.21). EXP2's input is always negative. | 12 to 16 instructions, 1 register                                        |
| MAXTEMPO (once/program) | WRDLD ACC32, hi; ORI ACC32, lo; CPY_SC MAXTEMPO, ACC32 (p.28 "WRDLD followed by ORI can load a 32-bit immediate", p.30, p.24)                                                                                                  | 3 instructions, only when more than the header's 32767 samples is needed |

Measured in the emulator (lower → compile → assemble → runProgram), two taps P apart:

| Path                                                                                     | 48 kHz                                                                               | 32 kHz                                                                       |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Speed binding, 1000 / 500 / 250 ms (tremolo, LFO→Gain, vibrato, chorus, flanger, phaser) | 1 / 2 / 4 Hz, all within 0.01%                                                       | 1 / 2 / 4 Hz, within 0.005%                                                  |
| Tremolo, 2000 ms / 125 ms                                                                | 0.5000 / 7.9999 Hz                                                                   | 0.4999 / 7.9998 Hz                                                           |
| Tremolo 1..3 Hz: 2000 ms / 250 ms / none                                                 | 1.0006 / 2.9995 / 1.0007 Hz                                                          | 1.0006 / 3.0000 / 1.0006 Hz                                                  |
| Wired Tap Tempo → tremolo, vibrato: 1000 / 500 / 250 ms                                  | 1.0000 / 2.0000 / 4.0000 Hz                                                          | 1.0000 / 1.9999 / 3.9999 Hz                                                  |
| Wired, wire range 1.5..20 Hz: 1000 / 250 ms                                              | 1.5009 / 4.0000 Hz                                                                   | 1.5009 / 3.9999 Hz                                                           |
| LED tap mode: 1000 / 500 / 250 ms                                                        | 1 / 2 / 4 Hz exactly; first blink on the tap                                         | same                                                                         |
| Delay (binding and wired): 1000 / 500 / 250 / 125 ms                                     | echo at 600.00 / 499.99 / 250.00 / 125.00 ms (was 599.98 / 499.97 / 249.99 / 124.99) | 600.00 / 500.00 / 250.00 / 125.00 ms (was 599.97 / 499.97 / 249.99 / 124.99) |
| Compressor Release 10..2000: none, 5, 100, 1000, 2000, 3000                              | 10.01, 10.01, 99.997, 999.97, 1999.94, 2000 ms                                       | 10.01, 10.01, 99.999, 999.99, 1999.97, 2000 ms                               |
| Comb Time 1..25: none, 10, 20, 40                                                        | 1.0002, 10.0000, 20.0000, 25.0000 ms                                                 | 1.0002, 9.9998, 19.9995, 25.0000 ms                                          |
| Release at 96 kHz: 500 / 1000 ms                                                         | 499.99 / 999.97 ms (taps further apart than 0.34 s were ignored before)              |                                                                              |

The clamp points of a rate are on the S.15 grid in the log domain, within 0.07%. The delay's own 600 ms scale used to encode one step low (MULTRI Dmax/32768 truncates, ADR-012), so echoes were up to about 1.3 samples early; that is fixed, see "Delay time on a control: accuracy". Tests: `packages/graph/test/audio/tap-tempo.test.ts`.

**MAXTEMPO.** It is SFR 44, 32 bits, read/write: the most samples allowed between two taps (IS p.41 SFR table; DS p.17, block 11). If the user waits longer after the first tap, the tap unit resets (IS p.48). The official assembler's header sets it to 32767 (docs/FXCORE_FACTS.md, SFR header word 7). That is 0.68 s at 48 kHz and 0.34 s at 96 kHz, so the old programs ignored taps 1 s apart at 48 kHz, and taps 0.5 s apart above 65 kHz.

- **What lowering does now:** it raises MAXTEMPO to twice the longest Longest time among the program's Tap Tempo blocks (visible and hidden), and to 2 s for an LED in tap mode. It writes MAXTEMPO at run time, in the first tap user's code, with the 3 instructions above, and only when the need is more than 32767. It never lowers it.
- **Why not a header preset:** the compiler only presets declared registers and LFO rates, so a header value for MAXTEMPO would need A1 (`.sreg maxtempo`). That would save the 3 instructions.
- **Tap Tempo · Longest time** now goes from 50 ms to 20 s, with a default of 2000 ms (was 50–680 ms, default 600). A tap binding's hidden Tap Tempo uses the setting's own top: the binding's max for a time, and 1 / the slowest rate for a rate.
- **`TAP_TOO_SLOW`:** if a program would need more than 2^31 − 1 samples, lowering refuses it in plain words ("At … kHz the chip can't wait … seconds between taps. Use a shorter Longest time or a lower sample rate."). That only happens at tens of MHz.
- **This departs from ADR-023's "clamp at the program's sample rate".** Clamping to 32767 samples would make taps 1 s apart impossible at 48 kHz. The Orchestrator needs to amend the ADR.
- **UNVERIFIED:** whether the hardware tap counter counts past 16 bits. The IS gives MAXTEMPO as 32 bits; the emulator counts in 32 bits.
- **UNVERIFIED:** debounce of the tap input on hardware. The emulator has none.

## Phaser 8 stages, Speed range and the square tremolo (Steve's phaser + tremolo pedal)

Measured in `packages/graph/test/audio/phaser-tremolo.test.ts` (emulator, 48 kHz; hardware parity UNVERIFIED).

- **Phaser · 8 stages.** With the sweep frozen (Depth 0, no feedback, Mix 50%) the impulse response shows four notches at 248.9, 835.3, 1863.4 and 5967.6 Hz, 76–85 dB deep. Theory, where each stage turns the phase by 22.5°, 67.5°, 112.5° and 157.5°: 248.9, 835.4, 1863.8, 5968.7 Hz.
- **Phaser · Speed on a control** used to run 4 times too fast: `setupLfo` scaled the register (Speed / 5 Hz) by the 20 Hz LFO value. A pot at 0.4 gave 8.04 Hz instead of 2.03 Hz. The flanger had the same fault (its Speed also stops at 5 Hz). `setupLfo` now takes the param's top. The phaser also scales by 2^k (k = 10 at 48 kHz) and shifts back with SRA (IS p.17), +1 instruction, so the rate is within 0.01% of the setting: pot 0.0915 / 0.4 / 1 → 0.5029 / 2.0293 / 4.9986 Hz (settings 0.5032 / 2.0295 / 4.9988 Hz). The flanger kept the plain MULTRI and was 2.1% slow (1.987 Hz at a 2.030 Hz setting); fixed since, see "Speed on a control: accuracy" below.
- **Phaser · Speed range.** Speed 0.5 Hz: Normal 0.5000 Hz, Fast 2.0001 Hz; 5 Hz Fast: 20.000 Hz. Speed on Pot 1 with the range on a switch: Fast is ×4 within 0.01% at every tested position (2.0123 / 8.1174 / 19.9943 Hz). Fast never needs a clamp: the top is 4 × 5 = 20 Hz, the top of the range the LFOs are designed for (DS p.13–14: higher rates distort the sine). The code still clamps a fixed Speed at 20 Hz.
- **Tremolo · Square.** The square comes from the sign of the chip's sine LFO (LFOn_S, IS p.41; DS p.13), made into a mask with SRA 31 (IS p.17) and ANDed with the input (IS p.30). At 100% Depth (fixed) the off half is exactly 0 (no multiply: in − in) and the on half is exactly the input. Rate and duty cycle at 2 / 5 / 10 Hz: 2.0000 / 5.0000 / 10.0000 Hz, 50.00% on. Depth 50%: off half 0.50003 of full (S.15 truncation of 0.5, as for Smooth).
  - **Depth on a control, at full: exactly silent** (Steve: "Fix all issues"). The bound depth d is scaled first, g = d · (1 + 2^−11) by MULTRI and SLS 1 (IS p.21, p.16), so it saturates at 0x7FFFFFFF for the top of a pot (4095/4096: 12-bit ADC, DS p.21–22; IS p.40), a switch or a wire at full, and an LFO near its peak. INV turns that into exactly −1.0 (IS p.30), MULTRR with the masked input gives exactly −in, and NEG (IS p.21) then SUBS take it away: in − in = 0. Before, the product in · d was scaled by 1 + 2^−12 after the multiply. A switch or wire at full (d = 1 − 2^−31) overshot by 2^−12, so the off half was −72 dB with its sign flipped, and the top of a pot left −144 dB. Measured with a steady 0.5 input (`phaser-tremolo.test.ts`), before → after: pot top −144.5 dB → exactly 0; Switch on (0/100%) −72.2 dB, 47999 inverted samples in 1 s → exactly 0, none inverted; a Switch block wired to Depth, the same; Depth on an LFO 0..100%: 1181 inverted samples, quietest −133.8 dB → none inverted, exactly 0 at the peaks. Pot at 0.5: off level 0.4998 of full. The only leftover is an input of exactly −1.0, where MULTRR saturates (−1.0 × −1.0, IS p.20) and 1 LSB remains. Cost: +3 instructions and +1 core register against the old bound path (Square with Depth on a control: 11 instructions, 1 register in the block); a fixed Depth is unchanged and byte-identical.
  - **Speed on a pot** was 0.9% slow (4.991 Hz at a 5.037 Hz setting), for Smooth too; fixed since (5.037 Hz), see "Speed on a control: accuracy" below.
  - **Clicks.** The edges are instant. On a sustained 233 Hz note at −6 dBFS, 16 of the 20 edges in 2 s jumped by more than twice the note's own largest step (0.015): up to 0.48 (−6.4 dBFS), 0.39 on average. That is an audible click on held notes, the hard sound Steve asked for. A softer edge (a 1–2 ms ramp, about 3–5 instructions and a register) could be added later as an option that is off by default.

## Speed on a control: accuracy (Steve: "Fix the inaccuracy")

Every block whose LFO rate can follow a control: `mod.tremolo`, `mod.vibrato`, `mod.chorus`, `control.lfo` (0.05–20 Hz), `mod.flanger` and `mod.phaser` (0.05–5 Hz; the phaser's Fast range ×4). All but the phaser go through `setupLfo`; the phaser has its own path with the same method. A constant Speed is a header preset of LFOn_F (DS p.13, IS p.41) and never had an error; those programs, and every program without a bound Speed, are byte-identical.

**Where the error came from.** Two S.15 immediates, whose step is 2^−15 of full scale (IS p.11), truncated by the assembler (ADR-012):

1. **The scale (every position).** The bound path multiplied the register (Speed / top) by the LFOn_F value of the top as one MULTRI immediate (IS p.21). For 20 Hz at 48 kHz that value is 2π·20/48000 = 0.00262, which is 85.79 steps, truncated to 85: 0.92% slow (32 kHz: 128.68 → 128, 0.53%). For the 5 Hz top it is 21.45 → 21: 2.1% slow (32 kHz: 32.17 → 32, 0.53%). **Fix:** `setupLfo` scales the immediate up by 2^k (k = 8 for 20 Hz and 10 for 5 Hz at 48 kHz; `rateShift`) and shifts back with SRA ACC32, k (IS p.17), as the phaser already did. +1 instruction.
2. **The slow end (left after fix 1).** Lowering adds the bottom of the binding with ADDSI (IS p.15). 0.05 Hz of a 20 Hz top is 0.0025, which is 81.92 steps, truncated to 81: pot 0 gave 0.0494 Hz, 1.1% slow. Anything under about 0.6 Hz was more than 0.1% slow, and the app's default curve for Speed is log, which spends the first third of the pot there. An inverted or antilog curve reaches its slow end through a truncated scale instead: 0.2032 Hz for 0.2048 Hz (−0.8%). **Fix:** Speed params are marked with `boundAsRate`, and lowering shapes them with `emitRateShape`. It uses the same curves but measures each curve from the slow end exactly (1 − s as s − 1 with ADDSI −1.0, which S.15 holds exactly). The scale keeps 15 bits (SRA when the span is narrow). The bottom is added as ADDI ACC32, r (IS p.14: a signed 16-bit integer in S.31 LSBs) for the part below one S.15 step, then ADDSI for the rest, so it lands to within 1 LSB with no register. +1 instruction (the ADDI); +1 more for an inverted or antilog curve (the 1 − s step) and for a span under 0.49 of the top (the SRA).

The pot itself reads round(p·4095)/4096 (12-bit ADC, DS p.21–22; IS p.40), so its top is 4095/4096: 19.995 Hz on a 0.05–20 Hz pot (−0.024%). Between the ends, the reading can be up to half a 12-bit step off the knob position: pot 0.1 reads 410/4096, +0.093% on a 0.05–20 Hz pot. That is the pot's resolution, not the code, so the tables give both.

**Measured** in `packages/graph/test/audio/speed-accuracy.test.ts` (emulator; hardware parity UNVERIFIED). A 500 Hz tone goes through the block. The LFO's period is read from the level (tremolo; control.lfo through Gain) or the phase (vibrato, chorus, flanger, phaser), over every whole cycle of the run. The method reads a constant Speed (exact LFOn_F) to within 0.01%. Speed on Pot 1, linear, full range, in Hz:

| Block (range)         | kHz | Pot 0.1: setting (pot reads) → before / after | Pot 0.4: setting (reads) → before / after | Pot 1: setting (reads) → before / after |
| --------------------- | --- | --------------------------------------------- | ----------------------------------------- | --------------------------------------- |
| mod.tremolo (0.05–20) | 48  | 2.0450 (2.0469) → 2.0276 / 2.0468             | 8.0300 (8.0281) → 7.9538 / 8.0279         | 20.000 (19.9951) → 19.8102 / 19.9969    |
| mod.tremolo           | 32  | 2.0450 (2.0469) → 2.0357 / 2.0467             | 8.0300 (8.0281) → 7.9852 / 8.0277         | 20.000 (19.9951) → 19.8893 / 19.9942    |
| mod.vibrato (0.05–20) | 48  | 2.0450 (2.0469) → 2.0276 / 2.0468             | 8.0300 (8.0281) → 7.9538 / 8.0279         | 20.000 (19.9951) → 19.8102 / 19.9970    |
| mod.vibrato           | 32  | 2.0450 (2.0469) → 2.0357 / 2.0467             | 8.0300 (8.0281) → 7.9852 / 8.0277         | 20.000 (19.9951) → 19.8893 / 19.9942    |
| mod.chorus (0.05–20)  | 48  | 2.0450 (2.0469) → 2.0276 / 2.0471             | 8.0300 (8.0281) → 7.9538 / 8.0279         | 20.000 (19.9951) → 19.8108 / 19.9939    |
| mod.chorus            | 32  | 2.0450 (2.0469) → 2.0353 / 2.0471             | 8.0300 (8.0281) → 7.9853 / 8.0277         | 20.000 (19.9951) → 19.8895 / 19.9935    |
| control.lfo (0.05–20) | 48  | 2.0450 (2.0469) → 2.0276 / 2.0468             | 8.0300 (8.0281) → 7.9535 / 8.0279         | 20.000 (19.9951) → 19.8116 / 19.9945    |
| control.lfo           | 32  | 2.0450 (2.0469) → 2.0354 / 2.0468             | 8.0300 (8.0281) → 7.9843 / 8.0277         | 20.000 (19.9951) → 19.8904 / 19.9940    |
| mod.flanger (0.05–5)  | 48  | 0.5450 (0.5455) → 0.5340 / 0.5455             | 2.0300 (2.0295) → 1.9872 / 2.0294         | 5.000 (4.9988) → 4.8946 / 4.9992        |
| mod.flanger           | 32  | 0.5450 (0.5455) → 0.5425 / 0.5455             | 2.0300 (2.0295) → 2.0186 / 2.0293         | 5.000 (4.9988) → 4.9727 / 4.9985        |
| mod.phaser Normal     | 48  | 0.5450 (0.5455) → 0.5454 / 0.5455             | 2.0300 (2.0295) → 2.0296 / 2.0297         | 5.000 (4.9988) → 4.9984 / 4.9984        |
| mod.phaser Normal     | 32  | 0.5450 (0.5455) → 0.5454 / 0.5454             | 2.0300 (2.0295) → 2.0292 / 2.0293         | 5.000 (4.9988) → 4.9987 / 4.9986        |
| mod.phaser Fast (×4)  | 48  | 2.1800 (2.1819) → 2.1815 / 2.1817             | 8.1200 (8.1181) → 8.1180 / 8.1182         | 20.000 (19.9952) → 19.9937 / 19.9939    |
| mod.phaser Fast (×4)  | 32  | 2.1800 (2.1819) → 2.1814 / 2.1820             | 8.1200 (8.1181) → 8.1167 / 8.1168         | 20.000 (19.9952) → 19.9933 / 19.9935    |

The phaser with its range on Switch 1 measures the same as fixed Fast. After the fix, every reading is within 0.02% of what the pot reading asks for (the test's limit is 0.05%). At the top, every block is within 0.035% of the knob's own top (limit 0.1%), and −0.024% of that is the 4095/4096 reading. The worst figure against the knob position is the chorus at pot 0.1, +0.105%: the pot reading 410/4096 for 0.1 accounts for +0.093% and the code for +0.012%.

The slow end, every curve (Speed on Pot 1; "before" has fix 1 only, so it isolates fix 2):

| Binding                         | Pot  | Asks for (Hz) | 48 kHz before → after    | 32 kHz before → after    |
| ------------------------------- | ---- | ------------- | ------------------------ | ------------------------ |
| tremolo 0.05–20 linear          | 0    | 0.0500        | 0.0494 (−1.13%) → 0.0500 | 0.0494 (−1.13%) → 0.0500 |
| tremolo 0.2–20 linear           | 0    | 0.2000        | 0.1996 (−0.21%) → 0.2000 | 0.1996 (−0.22%) → 0.2000 |
| tremolo 0.05–20 log             | 0.15 | 0.4983        | 0.4977 (−0.11%) → 0.4983 | 0.4977 (−0.11%) → 0.4983 |
| tremolo 0.2–20 linear, inverted | 1    | 0.2048        | 0.2032 (−0.80%) → 0.2048 | 0.2032 (−0.81%) → 0.2048 |
| tremolo 0.2–20 antilog          | 0    | 0.2000        | 0.1984 (−0.82%) → 0.2000 | 0.1984 (−0.82%) → 0.2000 |
| tremolo 0.3–20 log, inverted    | 0.9  | 4.0465        | 4.0452 (−0.03%) → 4.0468 | 4.0445 (−0.05%) → 4.0466 |
| flanger 0.1–5 linear            | 0    | 0.1000        | 0.0999 (−0.06%) → 0.1000 | 0.0999 (−0.06%) → 0.1000 |
| flanger 0.1–5 log               | 0.1  | 0.1491        | 0.1490 (−0.04%) → 0.1491 | 0.1490 (−0.04%) → 0.1491 |
| phaser 0.1–5 linear, inverted   | 1    | 0.1012        | 0.1008 (−0.36%) → 0.1012 | 0.1008 (−0.36%) → 0.1012 |

After the fix every case is within 0.01%. Speed on a switch: tremolo 0.3 / 6 Hz measures 0.3000 / 6.0001 Hz (32 kHz: 0.3000 / 5.9993), and flanger 0.15 / 3 Hz measures 0.1500 / 2.9997 Hz.

**Cost.** Measured on a whole Input → block → Output patch with Speed on Pot 1 from 0.05 Hz to the top, in instructions / core registers:

| Block                  | Constant Speed | Pot linear: before → after | Pot log (the app's default) | Pot log, inverted |
| ---------------------- | -------------- | -------------------------- | --------------------------- | ----------------- |
| mod.tremolo            | 11 / 3         | 17 / 4 → 19 / 4            | 18 / 4 → 20 / 4             | 18 / 4 → 21 / 4   |
| mod.vibrato            | 8 / 4          | 14 / 5 → 16 / 5            | 15 / 5 → 17 / 5             | 15 / 5 → 18 / 5   |
| mod.chorus             | 11 / 4         | 17 / 5 → 19 / 5            | 18 / 5 → 20 / 5             | 18 / 5 → 21 / 5   |
| control.lfo            | 9 / 3          | 15 / 3 → 17 / 3            | 16 / 3 → 18 / 3             | 16 / 3 → 19 / 3   |
| mod.flanger            | 14 / 5         | 20 / 6 → 22 / 6            | 21 / 6 → 23 / 6             | 21 / 6 → 24 / 6   |
| mod.phaser (any range) | 26 / 6         | 33 / 6 → 34 / 6            | 34 / 6 → 35 / 6             | 34 / 6 → 36 / 6   |

A bound Speed costs +2 instructions (the SRA in the block and the ADDI in the shape). The phaser costs +1, because it already had the SRA. An inverted or antilog curve adds 1 more. No core registers are added. An earlier version took the bottom from an S.31 header preset, which cost +1 core register; it was dropped because core registers are the tighter limit. Awkward Teen Phase (two Speeds on pots) goes from 120 to 123 of 1024 instructions, and its core registers stay at 13 of 16. A block's declared worst case (the table below) counts only the block's own code, so it rises by 1 for the 0–20 Hz blocks and the flanger; the shape belongs to lowering.

## Delay time on a control: accuracy (Steve: "Fix all issues")

Every block that reads a delay line at a controlled point: `time.delay`, `time.multitap` (every tap), `time.pingpong`, `time.comb` and `time.allpass`. The bar: the echo lands within 0.1 sample, or within 0.01% for times over 1000 samples, of what the pot reading or the taps ask. A constant Time is `WRDLD` (IS p.28) and never had an error; those programs, and every program without a controlled Time, are byte-identical.

**Where the error came from.** The same S.15 truncation as the Speed (ADR-012, ADR-022), in two places:

1. **The read scale (every position, every path).** The block turns the 0..1 control t into a read offset with `MULTRI t, Dmax/32768` (IS p.21): t · Dmax samples in bits 30:16 and the fraction in 15:0, which INTERP uses (IS p.38). Dmax/32768 is exactly on the S.15 grid (IS p.11), but the assembler encodes trunc(v · (2^31 − 1)) >> 16, so k/32768 comes out as k − 1. The scale was one sample short over the whole line: 1 sample at the top of every line, 1/1200 (0.08%) of a 25 ms comb, 1/4800 of a multi-tap's first tap. **Fix:** `emitDelayOffset` (shared/delayline.ts) writes the scale half a step up, (k + ½)/32768, which encodes to exactly k. No extra instruction. A share that is not a whole number of samples (a 4-tap multi-tap at 44.1 kHz: 13230 / 4 = 3307.5) is scaled up by 2^j and shifted back with `SRA ACC32, j` (IS p.17), as in ADR-022: +1 instruction for each such tap, none at 48 or 32 kHz.
2. **The shortest time of a binding (lowering).** `emitShape` added the bottom of the binding with ADDSI alone (IS p.15), truncated: 1 ms of a 600 ms delay is 54.6 steps, written as 54, 0.5 sample short at 48 kHz, 0.02% at the pot's 0.1. **Fix:** Time params are marked `boundAsLength`, and lowering shapes them with `emitRateShape` (the Speed method: the bottom added as ADDI, IS p.14, for the part under one S.15 step and ADDSI for the rest; SRA when the span is under 0.49 of the top), with its scale rounded to the nearest step instead of truncated. LFO rates keep the truncated scale, so their programs are unchanged.

Chorus, flanger and vibrato **Depth** were checked too and need no change: their scale is already written half a step up (`chorusDepth`), the shaped depth is within 0.03 sample of the pot reading before it is rounded to a whole sample (pot 0.1 / 0.5 / 1 at 48 and 32 kHz), and the whole-sample CHR depth equals the rounded reading at every point. On taps 125, 250 and 500 ms apart they sit exactly at their tops (20, 8, 5 ms), as asked. The reverb has no controlled time; the phaser's Depth is a sweep width in %, not a length.

**Measured** in `packages/graph/test/audio/delay-scale.test.ts` (emulator; hardware parity UNVERIFIED). An impulse goes in; the echo's centre (first moment over the two samples INTERP spreads it across) is the delay, to about 10^−4 sample. Time on Pot 1, linear over the param's whole range; the target is the setting at the chip's pot reading round(p · 4095)/4096 (DS_V1 p.21–22). Error in samples, before → after:

| Block (range)                   | kHz | Pot 0.1         | Pot 0.5         | Pot 1           |
| ------------------------------- | --- | --------------- | --------------- | --------------- |
| time.delay (1–600 ms)           | 48  | −0.675 → −0.034 | −1.210 → −0.170 | −1.879 → −0.340 |
| time.delay                      | 32  | −0.484 → −0.023 | −0.973 → −0.113 | −1.586 → −0.227 |
| time.multitap, 3rd tap (20–300) | 48  | −0.415 → −0.021 | −0.870 → −0.103 | −1.439 → −0.205 |
| time.multitap, 1st tap          | 48  | −0.245 → −0.007 | −0.646 → −0.034 | −1.146 → −0.068 |
| time.multitap, 3rd tap          | 32  | −0.330 → −0.014 | −0.758 → −0.068 | −1.293 → −0.137 |
| time.pingpong (20–200)          | 48  | −0.430 → +0.053 | −0.814 → +0.029 | −1.293 → +0.000 |
| time.pingpong                   | 32  | −0.350 → +0.035 | −0.726 → +0.020 | −1.195 → +0.000 |
| time.comb (1–25)                | 48  | −0.163 → −0.001 | −0.551 → −0.005 | −1.036 → −0.010 |
| time.comb                       | 32  | −0.154 → −0.001 | −0.541 → −0.003 | −1.024 → −0.007 |
| time.allpass (1–50)             | 48  | −0.149 → +0.003 | −0.560 → +0.013 | −1.073 → +0.026 |
| time.allpass                    | 32  | −0.139 → +0.002 | −0.543 → +0.009 | −1.049 → +0.018 |

Worst after, against the bar: 0.29 of it (time.delay at the pot's top, 0.34 sample of 28793, 1.2 × 10^−5). Before: up to 10 times the bar.

On tap tempo (two taps P apart; a Tap binding and a wired Tap Tempo block; the target is P clamped to the setting's top), error in samples, before → after, binding / wired:

| Block                   | kHz  | 125 ms                            | 250 ms                            | 500 ms                            |
| ----------------------- | ---- | --------------------------------- | --------------------------------- | --------------------------------- |
| time.delay              | 48   | −0.321 / −0.302 → −0.113 / −0.093 | −0.643 / −0.604 → −0.226 / −0.187 | −1.285 / −1.207 → −0.452 / −0.374 |
| time.delay              | 32   | −0.212 / −0.211 → −0.004 / −0.003 | −0.424 / −0.422 → −0.008 / −0.005 | −0.849 / −0.844 → −0.015 / −0.011 |
| time.multitap, 1st tap  | 48   | −0.454 / −0.448 → −0.038 / −0.031 | −0.909 / −0.896 → −0.075 / −0.062 | −1.000 / −1.000 → 0 / 0 (top)     |
| time.multitap, 3rd tap  | 32   | −0.420 / −0.419 → −0.004 / −0.003 | −0.841 / −0.839 → −0.008 / −0.005 | −1.000 / −1.000 → 0 / 0 (top)     |
| time.pingpong           | 48   | −0.631 / −0.499 → −0.006 / +0.126 | −1.000 / −1.000 → 0 / 0 (top)     | −1.000 / −1.000 → 0 / 0 (top)     |
| time.pingpong           | 32   | −0.724 / −0.676 → −0.099 / −0.051 | −1.000 / −1.000 → 0 / 0 (top)     | −1.000 / −1.000 → 0 / 0 (top)     |
| time.comb, time.allpass | both | −1.000 → 0 (all at their tops)    | −1.000 → 0                        | −1.000 → 0                        |

Worst after: 0.25 of the bar (before: 10 times). What is left on tap comes from the tap-time scale F, already rounded to the nearest S.15 step (`emitTapTime`): at most 2^−16 of the time, 0.45 sample at 500 ms at 48 kHz.

**Cost (gate 6).** Constant and unbound programs are byte-identical; the block code of a controlled Time keeps its instruction count (only the immediate changes). The shape lowering adds for a Time on a control costs +1 instruction (the ADDI) when the binding's shortest time has a rest under one S.15 step larger than 0.01% of itself (the default full-range binding of every block: Pot → Delay 12 → 13 instructions with the Pot block), and +1 more (the SRA) when the span is under 0.49 of the param's top (a quarter-range binding: 12 → 14). A pingpong on its full 20–200 ms range needs neither (18 → 18). Log and antilog curves keep their extra step (+1 each, as before). No core registers. Tap paths: no change in count. A 4-tap multi-tap at 44.1 kHz with a controlled Time: +2 SRA (taps 1 and 3). Delay memory is unchanged.

**Changed emulator hashes** (`emulator-regression.hashes.ts`, to be re-recorded by the owner): `time.delay-bound`, `time.multitap-bound`, `time.pingpong-bound`, `time.comb-bound`, `time.allpass-bound`, `switch-toggle-tap-mixer` (a Tap Tempo block wired into a delay Time) and `perf-pedal` (delay Time on a pot). **Changed snapshots:** blocks `codegen.test.ts` "time.{allpass,comb,delay,multitap,pingpong} with every bindable param bound" (the scale immediate only) and graph `lower.test.ts` "a whole M2 pedal lowers without errors" (the delay's scale immediate).

## Gain on a control: −60…+12 dB

Steve asked for Gain to boost on a pot too. A controlled Amount now reaches codegen as a dB level (dB / 60, −1…+0.2) and `emitDbGain` turns it into a gain: MULTRI by 60 / 6.02 / 32, ADDSI −2/32 − guard, EXP2 (IS p.21, p.15), then MULTRR with the input and SLS 2 (IS p.20, p.16). A constant Amount is unchanged, so programs with a fixed Amount are byte-identical.

- **Knob law.** A pot now moves the level in even dB steps. On a straight −60…+12 dB pot, 0 dB is at 5/6 of the travel (measured −0.014 dB there). Before, a −60…0 dB pot moved the ratio in a straight line: −12 / −6 / −2.5 dB at ¼ / ½ / ¾. Now the same −60…0 dB pot gives −45 / −30 / −15 dB there, and −60…+12 gives −42 / −24 / −6 dB.
- **Curves.** In dB, "linear" is the volume-pot ("audio taper") feel. The "log" curve now spends most of the travel near the bottom (−60…+12: −55.5 / −42 / −19.5 dB at ¼ / ½ / ¾), so a binding saved with "log" feels quieter than before.
- **Clipping.** At +12 dB the SLS saturates at full scale (IS p.16), the same as a fixed +12 dB. A full-scale or −6 dBFS 220 Hz wave keeps its sign on every sample: no wrap-around. The peak is 1.0 and 66–84% of samples are flat. THD is 23% at −6 dBFS and 35% at full scale.
- **Limits.** EXP2 needs a negative S5.26 input (IS p.21). At the top of the range the input is −0.00024 (`EXP2_GUARD` keeps it below 0), so the code never reaches what EXP2 does with a positive input (UNVERIFIED, not reached). MULTRR saturates only for −1 × −1 (IS p.20); the gain register is never negative. IS v1.2 uses S.31 registers, S.15 immediates and S5.26 for LOG2/EXP2. It has no S.23 or S1.14 format. The chip's EXP2 rounding is UNVERIFIED (STATUS Q3).
- **Cost.** The block goes from 2 to 6 instructions when Amount is controlled, with 1 core register. Including the binding shape lowering adds, a Pot → Gain wire goes from 5 to 10 instructions (old −60…0 dB linear: 3 + 2; new: 4 + 6). The M1 test patch's log −40…0 dB pot goes from 6 to 10. One register for the shaped value, as before.

## Phaser and flanger Feedback: no louder than the input

With feedback the phaser's all-pass chain (and the flanger's delay) comes round in phase at some pitch, and the loop boosts that pitch by 1 / (1 − |fb|). The sweep brings almost every pitch to that point, so a steady note peaked at +8 dB (phaser, Feedback 80%, Mix 50%) or +20 dB (flanger, Feedback 95%), and a real guitar's sustained notes clipped. Both blocks now feed the loop (1 − |fb|) · in + fb · last instead of in + fb · last, which scales the shifted sound by (1 − |fb|): its tallest peak is the input level and the dry/wet mix can't pass it either.

- **Phaser** (fb ≥ 0): in + fb · (last − in). SUBS last, in (IS p.15); MULTRI ACC32, fb or MULTRR ACC32, fbReg (IS p.21 / p.20); ADDS ACC32, in (IS p.14). +1 instruction, constant or bound, no registers.
- **Flanger**, constant fb: in + fb · (last − in) for fb > 0, in + fb · (last + in) for fb < 0 (ADDS instead of SUBS). +1 instruction. Bound fb (either sign): ABS fbReg (IS p.14), MULTRR ACC32, in, SUBS in, ACC32, CPY_CC t, ACC32 (IS p.23), MULTRR last, fbReg, ADDS ACC32, t. +4 instructions, +1 core register (sample lifetime).
- Feedback 0 emits no feedback code: byte-identical.

Measured in `packages/graph/test/audio/feedback-level.test.ts` (emulator; hardware parity UNVERIFIED): steady sines at −12 dBFS, peak output over a whole sweep, dB against the input, 48 kHz, Speed 0.5 Hz, Depth 100%, Normal range. Phaser, Mix 50%, at 82 / 147 / 300 / 1000 / 2000 / 5000 Hz, before → after:

| Stages | Feedback | Before                                | After                               |
| ------ | -------- | ------------------------------------- | ----------------------------------- |
| 4      | 0%       | −0.07 0.00 0.02 0.00 0.00 −0.06       | the same (byte-identical program)   |
| 4      | 20%      | 0.85 1.02 1.05 1.02 1.00 0.88         | −0.16 −0.01 0.03 0.00 −0.02 −0.14   |
| 4      | 40%      | 2.10 2.48 2.53 2.49 2.45 2.27         | −0.37 −0.02 0.02 −0.01 −0.04 −0.21  |
| 4      | 60%      | 3.76 4.78 4.83 4.85 4.78 4.60         | −0.94 −0.08 −0.04 −0.02 −0.05 −0.26 |
| 4      | 80%      | 5.61 7.93 7.93 7.93 7.93 7.93 (clips) | −2.83 −0.56 −0.51 −0.08 −0.05 −0.30 |
| 8      | 0%       | 0.19 0.12 0.05 0.01 0.00 0.00         | the same                            |
| 8      | 40%      | 2.52 2.54 2.54 2.49 2.45 2.27         | 0.01 0.02 0.03 −0.01 −0.03 −0.20    |
| 8      | 80%      | 6.49 7.32 7.93 7.93 7.93 7.93 (clips) | −1.97 −1.49 −0.75 −0.02 −0.06 −0.28 |

At Mix 100% the shifted sound alone peaked at exactly 1 / (1 − fb) before (+1.94 / +4.44 / +7.96 dB at 20 / 40 / 60%; 80% clipped at +12 dB = full scale) and now peaks at 0.00 to +0.12 dB from 300 Hz up. The sweeping stages themselves overshoot a little at low pitches with no feedback at all (8 stages: +0.4 dB at 82 Hz, Mix 100%; +1.5 dB on Fast, Mix 50%); that is unchanged, and feedback never adds to it (+0.1 dB at most). A pot on Feedback measures the same as the constant. 32 kHz and Fast are in the test.

Flanger, Depth 3 ms, Speed 0.25 Hz, sines at −30 dBFS so the old peaks do not clip, at the same pitches, before → after (Mix 50%): Feedback 95%: 20.2 19.9 18.4 18.2 17.0 14.6 → −0.10 −0.37 −1.33 −1.22 −1.66 −2.54; 60%: 4.9 … 4.5 → 0.00 0.00 −0.01 −0.02 −0.10 −0.31; −95%: −2.0 3.9 17.4 17.7 17.7 15.2 → −5.8 −5.8 −3.5 −3.2 −3.2 −3.5; −40%: −1.3 … −0.2 → −2.9 … −2.3. At very high feedback the ringing peak is narrow and the sweep passes it before it builds up, so mid and high pitches peak 1–3 dB under the input (up to −6 dB at 5 kHz, Mix 100%). Negative feedback is quieter with the dry sound mixed in, because at its peaks the copy is upside down; it also cuts the bass: with the copy alone (Mix 100%), −95% passes 82 Hz at −28.5 dB (before −2.8 dB), since the loop's gain at the lowest pitches is (1 − |fb|) / (1 + |fb|).

## Cost per block (instructions / core registers)

"Default" is the block as dropped onto the canvas. "Unbound worst" is the declared cost before this work. "Bound worst" is the new declared cost (`cost.test.ts` checks it against every bound / alone / all-but-one variant). Unbound programs are byte-identical to before: the codegen snapshots for every default and constant variant are unchanged.

| Block                    | Default          | Unbound worst | Bound worst       | Other                                                                                                    |
| ------------------------ | ---------------- | ------------- | ----------------- | -------------------------------------------------------------------------------------------------------- |
| util.gain                | 1 / 1            | 3 / 1         | 6 / 1             | was 2 / 1 bound (MULTRR)                                                                                 |
| dyn.compressor           | 23 / 6           | 25 / 7        | 45 / 9            | +1 MREG                                                                                                  |
| dyn.envelope             | 12 / 5           | 12 / 5        | 27 / 5            | +1 MREG                                                                                                  |
| dyn.drive                | 10 / 2           | 10 / 2        | 13 / 2            |                                                                                                          |
| dyn.hardclip             | 4 / 1            | 4 / 1         | 7 / 1             |                                                                                                          |
| dyn.asym                 | 18 / 4           | 18 / 4        | 26 / 5            |                                                                                                          |
| dyn.gate                 | 20 / 7           | 20 / 7        | 25 / 7            |                                                                                                          |
| dyn.chainsaw / dyn.metal | 64 / 10, 67 / 10 | unchanged     | 94 / 13, 111 / 12 | already bindable (main)                                                                                  |
| filter.dcblock           | 6 / 2            | 6 / 2         | 13 / 3            |                                                                                                          |
| filter.tilt              | 11 / 3           | 18 / 4        | 26 / 5            |                                                                                                          |
| filter.shelf             | 14 / 4           | 15 / 4        | 41 / 9            |                                                                                                          |
| filter.onepole           | 5 / 2            | 9 / 3         | 18 / 4            |                                                                                                          |
| filter.svf               | 13 / 4           | 19 / 6        | 55 / 12           |                                                                                                          |
| mod.chorus               | 7 / 1            | 9 / 1         | 14 / 1            | delay words unchanged (962); was 13 / 1 before the Speed fix                                             |
| mod.vibrato              | 4 / 1            | 6 / 1         | 11 / 1            | 242; was 10 / 1 before the Speed fix                                                                     |
| mod.flanger              | 11 / 2           | 13 / 2        | 21 / 3            | 386; was 16 / 2 before the Speed fix, 17 / 2 before feedback compensation                                |
| mod.tremolo              | 7 / 1            | 7 / 1         | 28 / 4            | 25 / 3 before full depth on a control was made exactly silent                                            |
| mod.phaser               | 23 / 4           | 31 / 4        | 73 / 13           | 8 MREGs; was 26 / 4 unbound, 49 / 9 bound, 6 MREGs (8 stages, Speed range); +1 for feedback compensation |
| time.multitap            | 17 / 3           | 22 / 3        | 61 / 9            |                                                                                                          |
| time.reverb              | 57 / 5           | 60 / 6        | 62 / 7            |                                                                                                          |
| util.pan                 | 4 / 2            | 22 / 3        | 38 / 6            |                                                                                                          |
| control.lfo              | 4 / 1            | 6 / 1         | 16 / 3            | was 15 / 3 before the Speed fix                                                                          |
| output.led               | 3 / 0            | 17 / 3        | 33 / 6            | 28 / 5 before the follow-mode hysteresis                                                                 |

ADR-030 raised some bound worst cases (instructions / core registers): drive 13 / 2 is unchanged in size, asym 36 / 6, metal 116 / 13, tilt 33 / 7, onepole 25 / 6, flanger 25 / 4, multitap 70 / 10, reverb 78 / 7, delay and comb 10 / 2, ping-pong 22 / 6. The declared costs in each block's `index.ts` are the source of truth.

The worst cases add up when everything is on a control at once. The largest single block, dyn.metal, uses 111 of the 1024 instructions. Core registers are the tighter limit: the resource meter shows them, and the allocator shares sample-lifetime registers between blocks.

## Settings that stay fixed: control configuration

These describe the control itself, not the sound, so they stay constants (confirmed with Steve via the coordinator):

- **Pot:** Pot number, Taper, Minimum, Maximum, Smoothing, Invert.
- **Switch:** Switch number, Mode (momentary / toggle), Invert.
- **Tap Tempo:** Longest time (50 ms to 20 s, default 2 s). Lowering raises MAXTEMPO (SFR 44, IS p.41, p.48) to twice the longest one, see "Tap tempo: faster taps are faster".
- **LED:** Light (USER0/1, chosen by the SET selector, IS p.38) and Invert, which follows how the LED is wired (polarity UNVERIFIED).

## What can't follow a control at runtime, and the nearest alternative

- **Delay-memory sizes.** The assembler lays out delay blocks (`.mem`, IS p.50) inside the fixed 32K-word memory (DS p.12). A program can't resize a line while it runs. _Alternative:_ a line whose length follows a control (Time, Depth) is reserved at its largest size, and the control moves the read point. The delay-word costs above already include this.
- **Which pot, switch or light a block uses.** The register or SFR is encoded into each instruction (CPY_CS of POTn / SWITCH, IS p.23; the SET selector, IS p.38). _Alternative:_ none needed. This is control configuration (above).
- **Three-position switches.** The FXCore switch inputs are single bits (DS p.18–19), so a three-way choice from one switch input can't exist. _Alternative:_ a pot in three zones, or two switches combined with a Math block into a control.

## Sandbox pedal: which controls are wired

From the MIT-licensed Sandbox design files (described here, not copied):

- **`SandboxFX_dev/BOMs/Panel.csv`:**
  - POT0–POT5 are six linear 10 kΩ pots, one per FXCore pot input (DS p.21–22: 12-bit pot inputs with selectable smoothing).
  - SW0–SW4 and the bypass switch are mini-toggle footprints.
  - A one-pole, eight-position rotary selects the program.
  - Two-pin headers break out the SW4, bypass and tap footswitches.
- **`SandboxFX_dev/Schematics/FXCore_Sandbox_Panel.pdf`:**
  - SW4 can be left off and a footswitch fitted to its header instead, giving a second stomp switch.
  - The bypass footswitch drives a D flip-flop that toggles ENABLE.
  - The tap footswitch goes to TAP.
  - The two user outputs light two panel LEDs. There are also an overflow LED and a power LED.
- **`SandboxFX_dev/README_FIRST.pdf`:**
  - Both stomp switches are momentary.
  - Bypass latches in the flip-flop.
  - DIP switches set mono/stereo and the sample rate, which is read only at power-up.
- **`SandboxFX_dev/BOMs/Main.csv`:** the board has the two DIP switches.
- **`SandboxFX_dev/Firmware/src/code.py`:** the RP2040 only watches the TAP and SW4 lines; it doesn't drive them.

**So on a Sandbox, every block setting can be put on any of the six pots, the five switches (SW0–SW3 toggles, SW4 toggle or footswitch) or the tap.** DS p.18–19 describes the switch inputs as pulled up and closed to ground, with debounced levels in the SWITCH register. Which level the emulator's SWnDB treats as "on" is UNVERIFIED (see `fxcore-core` emulator notes), so a switch binding's off/on may need swapping on hardware.

## Block × setting table

✓ = can follow that control. Every setting made bindable on this branch has a codegen snapshot, an emulated pot test with numbers and an emulated switch test (`bindable-*.test.ts`); settings that were bindable before keep their tests in `blocks-audio`, `m3-blocks-audio` and the metal tests, and a switch binding goes through the same lowering as a pot. "config" = control configuration, fixed by design (above).

| Block               | Setting                                                     | Pot            | Switch         |
| ------------------- | ----------------------------------------------------------- | -------------- | -------------- |
| util.gain           | Amount                                                      | ✓ (−60…+12 dB) | ✓ (−60…+12 dB) |
| util.mixer          | Mix                                                         | ✓              | ✓              |
| util.pan            | Pan / Flip left / Flip right                                | ✓ / ✓ / ✓      | ✓ / ✓ / ✓      |
| dyn.drive           | Drive / Level                                               | ✓ / ✓          | ✓ / ✓          |
| dyn.hardclip        | Drive / Level                                               | ✓ / ✓          | ✓ / ✓          |
| dyn.asym            | Drive / Asymmetry / Level                                   | ✓ / ✓ / ✓      | ✓ / ✓ / ✓      |
| dyn.compressor      | Threshold / Ratio / Attack / Release / Makeup               | ✓ ×5           | ✓ ×5           |
| dyn.envelope        | Attack / Release / Sensitivity                              | ✓ ×3           | ✓ ×3           |
| dyn.gate            | Threshold / Release                                         | ✓ / ✓          | ✓ / ✓          |
| dyn.chainsaw        | Drive / Low / Mid / High / Level                            | ✓ ×5           | ✓ ×5           |
| dyn.metal           | Distortion / Low / High / Mid Level / Mid Frequency / Level | ✓ ×6           | ✓ ×6           |
| filter.onepole      | Type / Cutoff                                               | ✓ / ✓          | ✓ / ✓          |
| filter.svf          | Type / Cutoff / Resonance                                   | ✓ / ✓ / ✓      | ✓ / ✓ / ✓      |
| filter.shelf        | Type / Corner / Boost-Cut                                   | ✓ / ✓ / ✓      | ✓ / ✓ / ✓      |
| filter.tilt         | Tilt / Pivot                                                | ✓ / ✓          | ✓ / ✓          |
| filter.dcblock      | Cutoff                                                      | ✓              | ✓              |
| mod.tremolo         | Speed / Depth / Shape                                       | ✓ ×3           | ✓ ×3           |
| mod.chorus          | Speed / Depth / Mix                                         | ✓ ×3           | ✓ ×3           |
| mod.vibrato         | Speed / Depth                                               | ✓ / ✓          | ✓ / ✓          |
| mod.flanger         | Speed / Sweep / Feedback / Mix                              | ✓ ×4           | ✓ ×4           |
| mod.phaser          | Speed / Depth / Feedback / Mix / Stages / Speed range       | ✓ ×6           | ✓ ×6           |
| time.delay          | Time / Feedback                                             | ✓ / ✓          | ✓ / ✓          |
| time.multitap       | Time / Echoes / Fade / Repeats                              | ✓ ×4           | ✓ ×4           |
| time.pingpong       | Time / Feedback / Mix                                       | ✓ ×3           | ✓ ×3           |
| time.comb           | Time / Feedback                                             | ✓ / ✓          | ✓ / ✓          |
| time.allpass        | Time / Amount                                               | ✓ / ✓          | ✓ / ✓          |
| time.reverb         | Decay / Tone / Mix                                          | ✓ ×3           | ✓ ×3           |
| control.lfo         | Speed / Phase                                               | ✓ / ✓          | ✓ / ✓          |
| control.pot         | Pot number, Taper, Min, Max, Smoothing, Invert              | config         | config         |
| control.switch      | Switch number, Mode, Invert                                 | config         | config         |
| control.tap         | Longest time                                                | config         | config         |
| output.led          | Signal / Mode / Turn-on point                               | ✓ / ✓ / ✓      | ✓ / ✓ / ✓      |
| output.led          | Light, Invert                                               | config         | config         |
| io.input, io.output | (no settings)                                               | —              | —              |
