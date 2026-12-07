import type { BlockDef } from '@fxstudio/contracts';
import { ALLPASS_TIME_MAX, ALLPASS_TIME_MIN, codegen } from './codegen.ts';

export const timeAllpass: BlockDef = {
  type: 'time.allpass',
  version: 1,
  category: 'time',
  title: 'All-Pass Diffuser',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'time',
      label: 'Time',
      kind: 'number',
      unit: 'ms',
      min: ALLPASS_TIME_MIN,
      max: ALLPASS_TIME_MAX,
      default: 8,
      step: 0.1,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'The gap between the tiny echoes the diffuser makes out of each sound.',
        low: '1 to 5 ms: the echoes blur into a soft smear on sharp sounds.',
        mid: '6 to 15 ms: a short, fluttery cloud after each click or pick.',
        high: '30 to 50 ms: separate, rattling echoes you can hear one by one.',
        sensibleRange: '2 to 20 ms.',
      },
    },
    {
      id: 'amount',
      label: 'Amount',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 90,
      default: 60,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of the sound is spread out into the echo cloud, and how long the cloud lasts.',
        low: '0%: just a delay of Time; nothing is smeared.',
        mid: '50 to 70%: a clear smear that dies quickly, the normal setting inside reverbs.',
        high: '80 to 90%: a long, ringing, metallic cloud.',
        sensibleRange: '40 to 70%.',
      },
    },
  ],
  cost: { instructions: 9, coreRegs: 2, delayWords: 2402 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Smears sharp sounds into a quick cloud of tiny echoes without changing their tone.',
    hearIt: { source: 'drum-beat', params: { time: 12, amount: 70 } },
    realWorld:
      'All-pass diffusers are hidden inside almost every digital reverb, where they turn a few echoes into a ' +
      'smooth wash. The shortest kind, one sample long, with a moving Amount, is what a phaser is made of.',
    tryThis: [
      'Play the drum beat with Time at 12 ms and Amount at 70%. Hear each hit turn into a short flutter.',
      'Put two or three All-Pass Diffusers in a row with different times (for example 5, 7 and 11 ms). The flutter becomes a smooth smear.',
      'Mix the output 50/50 with the original in a Mixer: now some pitches cancel and the sound gets a hollow colour.',
    ],
    underTheHood: {
      concept:
        'An all-pass sends the sound through a short delay with feedback, and also mixes a bit of the input ' +
        'straight to the output with the opposite sign. The two are balanced so exactly that every pitch comes ' +
        'out just as loud as it went in; only the timing changes. That is why it smears clicks without making ' +
        'the sound brighter or darker.',
      diagram: 'w = In - Amount x [w delayed by Time];  Out = Amount x w + [w delayed by Time]',
    },
    commonMistakes: [
      'Expecting a change on long, smooth notes: an all-pass keeps every pitch at the same level, so you mostly hear it on sharp sounds.',
      'Using one long Time (40 ms and up) to get reverb: you hear rattling echoes. Use several short ones, or the Small Reverb.',
    ],
    related: { blocks: ['time.comb', 'time.reverb', 'mod.phaser'], lessons: [] },
  },
  ui: { icon: 'delay' },
};
