import type { BlockDef } from '@fxstudio/contracts';
import { codegen, PINGPONG_TIME_MAX, PINGPONG_TIME_MIN } from './codegen.ts';

export const timePingpong: BlockDef = {
  type: 'time.pingpong',
  version: 1,
  category: 'time',
  title: 'Ping-Pong Echo',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [
    { id: 'l', label: 'Left', type: 'audio' },
    { id: 'r', label: 'Right', type: 'audio' },
  ],
  params: [
    {
      id: 'time',
      label: 'Time',
      kind: 'number',
      unit: 'ms',
      min: PINGPONG_TIME_MIN,
      max: PINGPONG_TIME_MAX,
      default: 150,
      step: 1,
      bindable: true,
      docs: {
        what: 'The time between one echo and the next, as they bounce from one side to the other.',
        low: '20 to 60 ms: a fast flutter that makes the sound feel wide.',
        mid: '100 to 150 ms: quick, clear bounces.',
        high: '180 to 200 ms: slower bounces, each one easy to hear on its own side.',
        sensibleRange: '100 to 200 ms. Link it to Tap Tempo to match the song.',
      },
    },
    {
      id: 'feedback',
      label: 'Feedback',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 90,
      default: 50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much quieter each left-right pair of echoes is than the pair before.',
        low: '0%: one echo on the left, then one on the right, then silence.',
        mid: '40 to 60%: the echoes bounce back and forth a few times and fade.',
        high: '80 to 90%: the echoes keep bouncing for many seconds.',
        sensibleRange: '30 to 60%.',
      },
    },
    {
      id: 'mix',
      label: 'Mix',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much echo you hear compared with your playing, on both sides.',
        low: '0%: only your playing, no echoes.',
        mid: '50%: your playing and the echoes at the same level.',
        high: '100%: only the echoes.',
        sensibleRange: '25 to 50%.',
      },
    },
  ],
  // ADR-030: +4 instructions and +1 register to round the feedback write toward zero.
  cost: { instructions: 22, coreRegs: 6, delayWords: 19204 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Echoes that bounce between the left and right speakers, back and forth.',
    hearIt: { source: 'guitar-note', params: { time: 180, feedback: 50, mix: 50 } },
    realWorld:
      'Ping-pong echoes are a favourite stereo effect in studios and on stereo pedalboards. They make a guitar ' +
      'sound wide and moving in pop, ambient and psychedelic music. You need two speakers or headphones to hear it.',
    tryThis: [
      'Wear headphones, set Feedback to 50% and play the single note. Hear the echoes jump from side to side.',
      'Set Feedback to 0%: you hear exactly one echo on the left and one on the right.',
      'Link Time to Tap Tempo and tap along with the drum beat.',
    ],
    underTheHood: {
      concept:
        'There are two echo memories, one for each side. Your playing goes into the left one. What comes out of ' +
        'the left memory is played on the left and also written into the right one; what comes out of the right ' +
        'memory is played on the right and sent back into the left one, a bit quieter. So the sound keeps ' +
        'crossing over.',
      diagram: 'In -> (+) -> [left memory] -> Left echo -> [right memory] -> Right echo -> x Feedback -> (+)',
    },
    commonMistakes: [
      'Wiring only one output: with only Left or only Right connected, half of the echoes are missing.',
      'Listening on one speaker: the bouncing only works in stereo.',
      'Using it with a long Delay: both need lots of echo memory and the chip may run out.',
    ],
    related: { blocks: ['time.delay', 'time.multitap', 'util.pan'], lessons: ['u2-l2-delay'] },
  },
  ui: { icon: 'delay' },
};
