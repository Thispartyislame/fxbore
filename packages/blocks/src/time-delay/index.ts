import type { BlockDef } from '@fxstudio/contracts';
import { codegen, TIME_MAX_MS } from './codegen.ts';

export const timeDelay: BlockDef = {
  type: 'time.delay',
  version: 1,
  category: 'time',
  title: 'Delay',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Echo', type: 'audio' }],
  params: [
    {
      id: 'time',
      label: 'Time',
      kind: 'number',
      unit: 'ms',
      min: 1,
      max: TIME_MAX_MS,
      default: 350,
      step: 1,
      bindable: true,
      docs: {
        what: 'How long after you play a note the echo comes back.',
        low: 'Under 50 ms the echo blends into the note and sounds like a thick double or a metallic ring.',
        mid: '100 to 300 ms gives the classic slapback and rhythmic echoes.',
        high: '400 to 600 ms gives long, spacious echoes you can play over.',
        sensibleRange:
          '80 to 500 ms. Link it to Tap Tempo to match the song: the echo comes back exactly as long after the note as the time between your last two taps, so tap faster and the echoes come quicker (600 ms at most).',
      },
    },
    {
      id: 'feedback',
      label: 'Feedback',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 95,
      default: 35,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of each echo is sent back in to make another echo.',
        low: 'At 0% you hear exactly one echo.',
        mid: 'Around 30 to 50% each echo fades out over a few repeats.',
        high: 'Above 80% one note keeps coming back for many seconds. If you keep playing, the echoes stack up into a roar.',
        sensibleRange: '20 to 60% for most playing.',
      },
    },
  ],
  // ADR-030: +4 instructions and +1 register to round the feedback write toward zero.
  cost: { instructions: 10, coreRegs: 2, delayWords: 28802 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes the sound repeat, like an echo bouncing off a far wall.',
    hearIt: { source: 'guitar-note', params: { time: 350, feedback: 40 } },
    realWorld:
      'Echo pedals are on nearly every pedalboard. Short slapback echoes are common in rockabilly and country, ' +
      'long repeating echoes in ambient and post-rock, and tap-tempo echoes in worship and pop music.',
    tryThis: [
      'Set Feedback to 0% and Time to 120 ms for a quick slapback, then mix it with the dry sound in a Mixer.',
      'Set Feedback to 95% and play one note. Each echo is only a little quieter than the one before, so the note keeps coming back for many seconds. Then keep playing and hear the echoes pile up.',
      'Put a Tone Filter on the Echo output to make each repeat darker, like an old tape echo.',
    ],
    underTheHood: {
      concept:
        'The chip has a big circular memory for sound. Every sample this block writes the input into the memory ' +
        'and reads back what it wrote a little while ago, so the old sound comes out later. Adding part of the ' +
        'old sound back into what gets written (feedback) makes repeats of repeats.',
      diagram: 'In -> (+) -> [delay memory] -> Echo out;  Echo x Feedback -> back into (+)',
    },
    commonMistakes: [
      'Plugging only the Echo output into the Output block: you hear the echoes but not your playing. Use a Mixer.',
      'Playing a lot with Feedback near the top: new notes stack on top of echoes that have not faded yet, so it gets loud and can distort. Turn Feedback down if it gets muddy.',
      'Using a very short time and expecting an echo: under about 50 ms the ear hears one thick sound instead.',
    ],
    related: { blocks: ['util.mixer', 'control.tap', 'filter.onepole'], lessons: ['u2-l2-delay'] },
  },
  ui: { icon: 'delay' },
};
