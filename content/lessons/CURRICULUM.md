# Curriculum map (Orchestrator-owned)

Each lesson is `<id>.md` (the text, one `##` section per step) plus `<id>.json` (a `LessonScript`, see
`packages/contracts/src/lessons.ts`). One new idea per step; the learner hears every change within 30 seconds.

| Unit            | Lesson id         | Title                          | New idea                                   | Blocks needed             |
| --------------- | ----------------- | ------------------------------ | ------------------------------------------ | ------------------------- |
| 1 Basics        | u1-l1-signal-path | Sound goes in, sound comes out | a pedal is a path from input to output     | io.input, io.output       |
| 1               | u1-l2-gain        | Louder and quieter             | gain; decibels as "how much louder"        | util.gain                 |
| 1               | u1-l3-clipping    | When louder breaks             | clipping, and why it can sound good or bad | util.gain, dyn.softclip   |
| 1               | u1-l4-knobs       | Put it on a knob               | binding a param to a pot                   | control.pot               |
| 1               | u1-l5-audition    | Hear it on the real pedal      | Audition vs Flash                          | —                         |
| 2 First effects | u2-l1-tremolo     | Wobble the volume              | LFOs: rate and depth                       | mod.tremolo, control.lfo  |
| 2               | u2-l2-delay       | Echo, echo                     | delay time and feedback                    | time.delay                |
| 2               | u2-l3-tone        | Darker and brighter            | low-pass and high-pass filters             | filter.onepole            |
| 2               | u2-l4-boost-drive | Boost and overdrive            | waveshaping                                | util.gain, dyn.waveshaper |

Units 3–7 follow brief §4.6 and are written at M3–M5.

## Conventions for lesson authors

- **Ids:** every node or edge a lesson refers to (`node:<id>`, `edge:<id>`, goal checks) must have that id set
  explicitly in the lesson's start patch under `content/lessons/patches/`. Never rely on generated ids.
- **Mono first:** guitar lessons wire the Left channel only until the stereo lesson (unit 3).
- **UI words:** name UI places exactly as the app labels them (e.g. "the Simulator tab"), and update the
  lesson if the label changes. The Playwright lesson test catches broken targets, not wrong wording.
- **Sound:** lessons promise sound. Until the emulator and stock guitar loops exist, no lesson passes the
  beginner check (brief §5 gate 9).
