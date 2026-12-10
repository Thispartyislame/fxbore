import type { BlockDef } from '@fxstudio/contracts';
import { codegen, COMB_TIME_MAX, COMB_TIME_MIN } from './codegen.ts';

export const timeComb: BlockDef = {
  type: 'time.comb',
  version: 1,
  category: 'time',
  title: 'Comb Filter',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'time',
      label: 'Time',
      kind: 'number',
      unit: 'ms',
      min: COMB_TIME_MIN,
      max: COMB_TIME_MAX,
      default: 5,
      step: 0.1,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'The gap between the tiny echoes. It sets the pitch you hear ringing: 1000 divided by the time in ms gives the pitch in Hz.',
        low: '1 to 2 ms: a high, whistling ring (500 to 1000 Hz).',
        mid: '4 to 8 ms: a metallic, robot-voice ring (125 to 250 Hz).',
        high: '15 to 25 ms: a low, boxy ring, almost a very short echo.',
        sensibleRange: '2 to 10 ms.',
      },
    },
    {
      id: 'feedback',
      label: 'Feedback',
      kind: 'number',
      unit: '%',
      min: -95,
      max: 95,
      default: 70,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of each tiny echo goes round again. More feedback makes the ring stronger and longer. Minus values flip the sound over each time round, which makes a hollower ring an octave lower.',
        low: '-95 to -50%: a hollow, clarinet-like ring, an octave below the plus setting.',
        mid: '0 to 40%: a faint colour, hardly any ring.',
        high: '70 to 95%: a strong, metallic ring that keeps sounding after the note.',
        sensibleRange: '-80 to +80%.',
      },
    },
  ],
  // ADR-030: +4 instructions and +1 register to round the feedback write toward zero.
  cost: { instructions: 10, coreRegs: 2, delayWords: 1202 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Adds a metallic, ringing pitch to the sound with very fast echoes.',
    hearIt: { source: 'drum-beat', params: { time: 4, feedback: 85 } },
    realWorld:
      'Comb filters make the metallic "robot" sounds in electronic music and sci-fi sound effects. They are also ' +
      'one of the building blocks inside every reverb, and the sound of a flanger frozen in place.',
    tryThis: [
      'Play the drum beat with Time at 4 ms and Feedback at 85%. Hear the hi-hat ring at a pitch.',
      'Change Time from 2 ms to 10 ms and hear the ringing pitch drop.',
      'Set Feedback to -85%: the ring sounds hollower and an octave lower.',
    ],
    underTheHood: {
      concept:
        'The block adds a delayed copy of its own output back to the input, again and again, with a gap of only ' +
        'a few milliseconds. Echoes that close together repeat hundreds of times a second, and the ear hears ' +
        'that repetition as a pitch. Pitches that fit the gap get louder (the "teeth" of the comb), the ones in ' +
        'between get quieter.',
      diagram: 'In -> (+) -> Out;  Out -> [delay Time] -> x Feedback -> (+)',
    },
    commonMistakes: [
      'High Feedback on a loud sound: the ringing pitches can get up to 20 times louder than the input and clip.',
      'Expecting to hear separate echoes: below about 30 ms they melt into a pitch. Use a Delay for echoes.',
    ],
    related: { blocks: ['time.allpass', 'time.reverb', 'mod.flanger'], lessons: [] },
  },
  ui: { icon: 'delay' },
};
