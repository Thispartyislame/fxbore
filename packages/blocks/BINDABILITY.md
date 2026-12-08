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
| LED · Turn-on point                | (a) SUBS sig, thr in place of ADDSI                                                                     | 0 (−1 with a fixed Signal)                                          | exact (with a fixed signal, at exactly the point it stays dark: one S.15 step)                                                                     |                                                                                |
| LED · Mode                         | (c) both modes run, one picked                                                                          | +10, +2 against tap mode (27 / 5)                                   | bit-exact; the tap counter keeps time while following                                                                                              |                                                                                |

Gain · Amount was bindable before, but only from −60 to 0 dB, as a ratio; it now covers −60…+12 dB like the boosts (Steve: "Let Gain boost on a pot too"). The other settings that were already bindable are not repeated here: Mixer, Pan, Delay, Comb, All-pass, Ping-pong, Tremolo, LFO speed, the filter cutoffs and the metal blocks. The one-pole and SVF cutoffs use the earlier straight-line mapping, which is exact only at the two ends of the range. A fitted curve, as for the shelf, is a possible follow-up.

## Phaser 8 stages, Speed range and the square tremolo (Steve's phaser + tremolo pedal)

Measured in `packages/graph/test/audio/phaser-tremolo.test.ts` (emulator, 48 kHz; hardware parity UNVERIFIED).

- **Phaser · 8 stages.** With the sweep frozen (Depth 0, no feedback, Mix 50%) the impulse response shows four notches at 248.9, 835.3, 1863.4 and 5967.6 Hz, 76–85 dB deep. Theory, where each stage turns the phase by 22.5°, 67.5°, 112.5° and 157.5°: 248.9, 835.4, 1863.8, 5968.7 Hz.
- **Phaser · Speed on a control** used to run 4 times too fast: `setupLfo` scaled the register (Speed / 5 Hz) by the 20 Hz LFO value. A pot at 0.4 gave 8.04 Hz instead of 2.03 Hz. The flanger had the same fault (its Speed also stops at 5 Hz). `setupLfo` now takes the param's top. The phaser also scales by 2^k (k = 10 at 48 kHz) and shifts back with SRA (IS p.17), +1 instruction, so the rate is within 0.01% of the setting: pot 0.0915 / 0.4 / 1 → 0.5029 / 2.0293 / 4.9986 Hz (settings 0.5032 / 2.0295 / 4.9988 Hz). The flanger keeps the plain MULTRI, now 2.1% slow (1.987 Hz at a 2.030 Hz setting): its 5 Hz LFO value is 21.4 S.15 steps, truncated to 21.
- **Phaser · Speed range.** Speed 0.5 Hz: Normal 0.5000 Hz, Fast 2.0001 Hz; 5 Hz Fast: 20.000 Hz. Speed on Pot 1 with the range on a switch: Fast is ×4 within 0.01% at every tested position (2.0123 / 8.1174 / 19.9943 Hz). Fast never needs a clamp: the top is 4 × 5 = 20 Hz, the top of the range the LFOs are designed for (DS p.13–14: higher rates distort the sine). The code still clamps a fixed Speed at 20 Hz.
- **Tremolo · Square.** The square comes from the sign of the chip's sine LFO (LFOn_S, IS p.41; DS p.13), made into a mask with SRA 31 (IS p.17) and ANDed with the input (IS p.30). At 100% Depth (fixed) the off half is exactly 0 (no multiply: in − in) and the on half is exactly the input. Rate and duty cycle at 2 / 5 / 10 Hz: 2.0000 / 5.0000 / 10.0000 Hz, 50.00% on. Depth 50%: off half 0.50003 of full (S.15 truncation of 0.5, as for Smooth).
  - **Depth on a pot.** The pot's top reads 4095/4096 (DS p.20), so the off half would only fall to −72 dB. With Depth on a control the square term is scaled by 1 + 2^−12 (MULTRI, SLS 1; +2 instructions), so the top of the pot gives −144 dB.
  - **Speed on a pot** is 0.9% slow (4.991 Hz at a 5.037 Hz setting), for Smooth too: the shared 0–20 Hz path multiplies by the 20 Hz LFO value as one S.15 immediate (85.8 steps, truncated to 85). The phaser's shift method would fix it for 1 instruction per block; not done here, because it changes every bound 0–20 Hz LFO program.
  - **Clicks.** The edges are instant. On a sustained 233 Hz note at −6 dBFS, 16 of the 20 edges in 2 s jumped by more than twice the note's own largest step (0.015): up to 0.48 (−6.4 dBFS), 0.39 on average. That is an audible click on held notes, the hard sound Steve asked for. A softer edge (a 1–2 ms ramp, about 3–5 instructions and a register) could be added later as an option that is off by default.

## Gain on a control: −60…+12 dB

Steve asked for Gain to boost on a pot too. A controlled Amount now reaches codegen as a dB level (dB / 60, −1…+0.2) and `emitDbGain` turns it into a gain: MULTRI by 60 / 6.02 / 32, ADDSI −2/32 − guard, EXP2 (IS p.21, p.15), then MULTRR with the input and SLS 2 (IS p.20, p.16). A constant Amount is unchanged, so programs with a fixed Amount are byte-identical.

- **Knob law.** A pot now moves the level in even dB steps. On a straight −60…+12 dB pot, 0 dB is at 5/6 of the travel (measured −0.014 dB there). Before, a −60…0 dB pot moved the ratio in a straight line: −12 / −6 / −2.5 dB at ¼ / ½ / ¾. Now the same −60…0 dB pot gives −45 / −30 / −15 dB there, and −60…+12 gives −42 / −24 / −6 dB.
- **Curves.** In dB, "linear" is the volume-pot ("audio taper") feel. The "log" curve now spends most of the travel near the bottom (−60…+12: −55.5 / −42 / −19.5 dB at ¼ / ½ / ¾), so a binding saved with "log" feels quieter than before.
- **Clipping.** At +12 dB the SLS saturates at full scale (IS p.16), the same as a fixed +12 dB. A full-scale or −6 dBFS 220 Hz wave keeps its sign on every sample: no wrap-around. The peak is 1.0 and 66–84% of samples are flat. THD is 23% at −6 dBFS and 35% at full scale.
- **Limits.** EXP2 needs a negative S5.26 input (IS p.21). At the top of the range the input is −0.00024 (`EXP2_GUARD` keeps it below 0), so the code never reaches what EXP2 does with a positive input (UNVERIFIED, not reached). MULTRR saturates only for −1 × −1 (IS p.20); the gain register is never negative. IS v1.2 uses S.31 registers, S.15 immediates and S5.26 for LOG2/EXP2. It has no S.23 or S1.14 format. The chip's EXP2 rounding is UNVERIFIED (STATUS Q3).
- **Cost.** The block goes from 2 to 6 instructions when Amount is controlled, with 1 core register. Including the binding shape lowering adds, a Pot → Gain wire goes from 5 to 10 instructions (old −60…0 dB linear: 3 + 2; new: 4 + 6). The M1 test patch's log −40…0 dB pot goes from 6 to 10. One register for the shaped value, as before.

## Cost per block (instructions / core registers)

"Default" is the block as dropped onto the canvas. "Unbound worst" is the declared cost before this work. "Bound worst" is the new declared cost (`cost.test.ts` checks it against every bound / alone / all-but-one variant). Unbound programs are byte-identical to before: the codegen snapshots for every default and constant variant are unchanged.

| Block                    | Default          | Unbound worst | Bound worst       | Other                                                                      |
| ------------------------ | ---------------- | ------------- | ----------------- | -------------------------------------------------------------------------- |
| util.gain                | 1 / 1            | 3 / 1         | 6 / 1             | was 2 / 1 bound (MULTRR)                                                   |
| dyn.compressor           | 23 / 6           | 25 / 7        | 45 / 9            | +1 MREG                                                                    |
| dyn.envelope             | 12 / 5           | 12 / 5        | 27 / 5            | +1 MREG                                                                    |
| dyn.drive                | 10 / 2           | 10 / 2        | 13 / 2            |                                                                            |
| dyn.hardclip             | 4 / 1            | 4 / 1         | 7 / 1             |                                                                            |
| dyn.asym                 | 18 / 4           | 18 / 4        | 26 / 5            |                                                                            |
| dyn.gate                 | 20 / 7           | 20 / 7        | 25 / 7            |                                                                            |
| dyn.chainsaw / dyn.metal | 64 / 10, 67 / 10 | unchanged     | 94 / 13, 111 / 12 | already bindable (main)                                                    |
| filter.dcblock           | 6 / 2            | 6 / 2         | 13 / 3            |                                                                            |
| filter.tilt              | 11 / 3           | 18 / 4        | 26 / 5            |                                                                            |
| filter.shelf             | 14 / 4           | 15 / 4        | 41 / 9            |                                                                            |
| filter.onepole           | 5 / 2            | 9 / 3         | 18 / 4            |                                                                            |
| filter.svf               | 13 / 4           | 19 / 6        | 55 / 12           |                                                                            |
| mod.chorus               | 7 / 1            | 9 / 1         | 13 / 1            | delay words unchanged (962)                                                |
| mod.vibrato              | 4 / 1            | 6 / 1         | 10 / 1            | 242                                                                        |
| mod.flanger              | 10 / 2           | 12 / 2        | 16 / 2            | 386                                                                        |
| mod.tremolo              | 7 / 1            | 7 / 1         | 24 / 3            | was 9 / 1 bound (Shape)                                                    |
| mod.phaser               | 22 / 4           | 30 / 4        | 72 / 13           | 8 MREGs; was 26 / 4 unbound, 49 / 9 bound, 6 MREGs (8 stages, Speed range) |
| time.multitap            | 17 / 3           | 22 / 3        | 61 / 9            |                                                                            |
| time.reverb              | 57 / 5           | 60 / 6        | 62 / 7            |                                                                            |
| util.pan                 | 4 / 2            | 22 / 3        | 38 / 6            |                                                                            |
| control.lfo              | 4 / 1            | 6 / 1         | 15 / 3            |                                                                            |
| output.led               | 3 / 0            | 17 / 3        | 28 / 5            |                                                                            |

The worst cases add up when everything is on a control at once. The largest single block, dyn.metal, uses 111 of the 1024 instructions. Core registers are the tighter limit: the resource meter shows them, and the allocator shares sample-lifetime registers between blocks.

## Settings that stay fixed: control configuration

These describe the control itself, not the sound, so they stay constants (confirmed with Steve via the coordinator):

- **Pot:** Pot number, Taper, Minimum, Maximum, Smoothing, Invert.
- **Switch:** Switch number, Mode (momentary / toggle), Invert.
- **Tap Tempo:** Longest time. This sets MAXTEMPO, which is read with the tap logic (IS p.47–48).
- **LED:** Light (USER0/1, chosen by the SET selector, IS p.38) and Invert, which follows how the LED is wired (polarity UNVERIFIED).

## What can't follow a control at runtime, and the nearest alternative

- **Delay-memory sizes.** The assembler lays out delay blocks (`.mem`, IS p.50) inside the fixed 32K-word memory (DS p.12). A program can't resize a line while it runs. _Alternative:_ a line whose length follows a control (Time, Depth) is reserved at its largest size, and the control moves the read point. The delay-word costs above already include this.
- **Which pot, switch or light a block uses.** The register or SFR is encoded into each instruction (CPY_CS of POTn / SWITCH, IS p.23; the SET selector, IS p.38). _Alternative:_ none needed. This is control configuration (above).
- **Three-position switches.** The FXCore switch inputs are single bits (DS p.18–19), so a three-way choice from one switch input can't exist. _Alternative:_ a pot in three zones, or two switches combined with a Math block into a control.

## Sandbox pedal: which controls are wired

From the MIT-licensed Sandbox design files (described here, not copied):

- **`SandboxFX_dev/BOMs/Panel.csv`:**
  - POT0–POT5 are six linear 10 kΩ pots, one per FXCore pot input (DS p.20: 12-bit pot inputs with selectable smoothing).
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
