import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const timeReverb: BlockDef = {
  type: 'time.reverb',
  version: 1,
  category: 'time',
  title: 'Small Reverb',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'decay',
      label: 'Decay',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How long the reverb keeps sounding after you stop playing: the size of the room.',
        low: '0 to 20%: a small room; the sound dies away in about half a second to three quarters of a second.',
        mid: '50%: a medium hall; about one second before it fades out.',
        high: '90 to 100%: a huge space that rings for many seconds (about 10 at 100%).',
        sensibleRange: '20 to 70%.',
      },
    },
    {
      id: 'tone',
      label: 'Tone',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 30,
      step: 1,
      bindable: true,
      docs: {
        what: 'How quickly the high, bright part of the reverb fades compared with the low part.',
        low: '0%: bright and metallic; the highs ring as long as the lows.',
        mid: '30 to 50%: like a real room, the tail gets darker as it fades.',
        high: '100%: a dark, soft tail.',
        sensibleRange: '20 to 60%.',
      },
    },
    {
      id: 'mix',
      label: 'Mix',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 30,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much reverb you hear compared with your playing.',
        low: '0 to 15%: just a touch of space behind the guitar.',
        mid: '25 to 40%: a clear room sound around your playing.',
        high: '70 to 100%: mostly or only the reverb, a washed-out, faraway sound.',
        sensibleRange: '15 to 40%.',
      },
    },
  ],
  // Unbound: up to 76 instructions, 6 core registers. Tone on a control: +2 and +1 (78 and 7). ADR-030: +4 per comb
  // to round its feedback write toward zero.
  cost: { instructions: 78, coreRegs: 7, delayWords: 5614 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes it sound like you are playing in a room or a hall instead of a small box.',
    hearIt: { source: 'guitar-note', params: { decay: 60, tone: 40, mix: 40 } },
    realWorld:
      'Reverb is the most common effect of all: it is built into most guitar amps and used on nearly every ' +
      'recording. Short rooms suit rock and funk; long, washy halls suit ballads, ambient music and post-rock.',
    tryThis: [
      'Play the single note with Mix at 100% and Decay at 0%, then at 90%. Hear the tail grow from a short room to a huge hall.',
      'Set Tone to 0% and then 100%. Hear the tail go from bright and ringing to dark and soft.',
      'Put a Delay before the reverb: the echoes melt into the room.',
    ],
    underTheHood: {
      concept:
        'A room is full of echoes bouncing between the walls. This block fakes that with four very short echo ' +
        'loops (comb filters, 25 to 30 ms each) running side by side, so their echoes never line up, and then ' +
        'two all-pass diffusers that smear the echoes into a smooth wash. Decay sets how much of each loop goes ' +
        'round again; Tone averages neighbouring samples in each loop so the highs die first. It uses about ' +
        "5600 of the chip's 32768 echo-memory slots (17% at 48 kHz), roughly 60 instructions, and no LFOs.",
      diagram:
        'In / 8 -> [comb 25 ms] [comb 27 ms] [comb 28 ms] [comb 30 ms] -> sum -> [all-pass 5 ms] -> [all-pass 1.7 ms] -> mix -> Out',
    },
    commonMistakes: [
      'Putting a Drive after the reverb: the whole tail gets distorted into mush. Put drives before reverbs.',
      'Decay near 100% with Mix high: the tail never seems to end and covers your playing.',
    ],
    related: { blocks: ['time.comb', 'time.allpass', 'time.delay', 'util.mixer'], lessons: [] },
  },
  ui: { icon: 'delay' },
};
