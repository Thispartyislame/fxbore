import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MAX, RATE_MIN } from '../shared/lfo.ts';
import { codegen } from './codegen.ts';

export const controlLfo: BlockDef = {
  type: 'control.lfo',
  version: 1,
  category: 'control',
  title: 'LFO',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'control' }],
  params: [
    {
      id: 'rate',
      label: 'Speed',
      kind: 'number',
      unit: 'Hz',
      min: RATE_MIN,
      max: RATE_MAX,
      default: 1,
      step: 0.05,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How many times per second the wave goes up and down.',
        low: 'Under 0.5 Hz: a slow sweep that takes seconds to come back.',
        mid: '1 to 5 Hz: a steady, musical wobble.',
        high: 'Above 10 Hz: a fast flutter.',
        sensibleRange:
          '0.2 to 8 Hz. Link it to Tap Tempo and it makes one wave per tap: tap faster and it speeds up.',
      },
    },
    {
      id: 'waveform',
      label: 'Phase',
      kind: 'enum',
      unit: 'none',
      default: 'sine',
      options: [
        { value: 'sine', label: 'Sine' },
        { value: 'cosine', label: 'Cosine (a quarter-cycle ahead)' },
      ],
      bindable: true,
      docs: {
        what: 'Picks the smooth sine wave or the same wave a quarter of a cycle ahead (cosine).',
        low: 'Sine: starts in the middle and rises.',
        mid: 'Both shapes sound the same on their own; the difference shows when you use two together.',
        high: 'Cosine: starts at the top. Use it with a sine LFO for left/right movement.',
        sensibleRange: 'Sine, unless you are pairing two wobbles.',
      },
    },
  ],
  // Unbound: up to 6 instructions, 1 core register. Phase on a control: +9 and +2 (16 and 3 with Speed too).
  cost: { instructions: 16, coreRegs: 3, sineLfos: 1 },
  codegen,
  docs: {
    oneLiner:
      'A slow wave that moves a setting up and down by itself, like an invisible hand turning a knob.',
    hearIt: { source: 'guitar-chords', params: { rate: 2 } },
    realWorld:
      'Every modulation pedal has an LFO inside: tremolo, chorus, flanger, phaser and vibrato all use one. ' +
      'Linking an LFO to a filter cutoff gives an automatic wah, and linking it to volume gives tremolo.',
    tryThis: [
      "Link the LFO to a Gain block's Amount and hear the volume pulse: you just built a tremolo.",
      "Link the LFO to a Tone Filter's Cutoff with Speed around 1 Hz for an automatic wah sweep.",
      "Link a Pot to the LFO's Speed so one pot controls how fast the wobble goes.",
    ],
    underTheHood: {
      concept:
        'LFO stands for low-frequency oscillator: a wave too slow to hear as a note. The chip has four built-in ' +
        'sine LFOs that run on their own. This block picks one, sets its speed, and rescales the wave from ' +
        '-1..+1 to 0..1 so it can move any setting through its range.',
      diagram: 'chip LFO (sine, -1..+1) -> ((wave + 1) / 2) -> Out (0..1)',
    },
    commonMistakes: [
      'Using more than four LFOs in total: the chip has only four, and tremolo and chorus each use one too.',
      'Setting Speed very high and expecting a pitch: an LFO is meant for slow movement.',
    ],
    related: { blocks: ['mod.tremolo', 'mod.chorus', 'control.pot'], lessons: ['u2-l1-tremolo'] },
  },
  ui: { icon: 'lfo' },
};
