import type { BlockDef } from '@fxstudio/contracts';
import { codegen, SHELF_FREQ_MAX, SHELF_FREQ_MIN, SHELF_GAIN_MAX, SHELF_GAIN_MIN } from './codegen.ts';

export const filterShelf: BlockDef = {
  type: 'filter.shelf',
  version: 1,
  category: 'filter',
  title: 'Shelf EQ',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'mode',
      label: 'Type',
      kind: 'enum',
      unit: 'none',
      default: 'low',
      options: [
        { value: 'low', label: 'Low shelf (bass)' },
        { value: 'high', label: 'High shelf (treble)' },
      ],
      bindable: true,
      docs: {
        what: 'Whether this EQ works on the low end (bass) or the high end (treble) of the sound.',
        low: 'Low shelf: changes everything below the Corner, like a bass knob.',
        mid: 'Use one of each, one after the other, to get a bass knob and a treble knob.',
        high: 'High shelf: changes everything above the Corner, like a treble knob.',
        sensibleRange: 'Low shelf for warmth or less boom, high shelf for sparkle or less fizz.',
      },
    },
    {
      id: 'freq',
      label: 'Corner',
      kind: 'number',
      unit: 'Hz',
      min: SHELF_FREQ_MIN,
      max: SHELF_FREQ_MAX,
      default: 250,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'Where the shelf starts: the pitch that divides "low end" from "high end" for this EQ.',
        low: '60 to 150 Hz: only the deepest bass is changed.',
        mid: '200 to 800 Hz: the body of the guitar is included.',
        high: '3000 to 8000 Hz: only the top sparkle and hiss is changed.',
        sensibleRange:
          '100 to 300 Hz for a low shelf, 2000 to 5000 Hz for a high shelf. On a pot the chip works the filter out from a close fit (within 0.2% of the shown frequency at 48 kHz, 0.7% at 24 kHz).',
      },
    },
    {
      id: 'gain',
      label: 'Boost / Cut',
      kind: 'number',
      unit: 'dB',
      min: SHELF_GAIN_MIN,
      max: SHELF_GAIN_MAX,
      default: 6,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'How much the shelf turns its part of the sound up (plus) or down (minus).',
        low: '-15 to -6 dB: that end of the sound mostly disappears.',
        mid: '-3 to +3 dB: a gentle nudge you feel more than hear.',
        high: '+6 to +12 dB: a big boost; loud notes can start to clip.',
        sensibleRange:
          '-6 to +6 dB. A pot, switch or LFO can move it through the whole range, cut and boost, in even dB steps.',
      },
    },
  ],
  // 48 kHz worst case. One more instruction when the Corner is above a quarter of the sample rate (codegen).
  // Unbound: up to 15 instructions, 4 core registers. Mode, Corner and Boost / Cut on controls: 41 and 9.
  cost: { instructions: 41, coreRegs: 9 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Turns the bass or the treble up or down, like the tone knobs on an amp.',
    hearIt: { source: 'bass-note', params: { mode: 'low', freq: 200, gain: 9 } },
    realWorld:
      'Shelf EQs are the bass and treble knobs on amps, mixing desks and hi-fi systems. On a pedalboard they ' +
      'warm up a thin guitar, tame a boomy one, or add sparkle after a dark drive.',
    tryThis: [
      'Pick Low shelf at 200 Hz and play the bass note. Go from -12 dB to +9 dB and hear the boom come and go.',
      'Pick High shelf at 3000 Hz and turn it to +9 dB on strummed chords. Hear the strings get crisp.',
      'Put a High shelf at -6 dB after a Drive to smooth out the fizz at the top.',
    ],
    underTheHood: {
      concept:
        'A smoothing filter makes a copy of the sound with only the lows in it. Taking that away from the ' +
        'original leaves the highs. The shelf turns one of the two parts up or down by the Boost / Cut amount ' +
        'and adds the parts back together. Far from the Corner you get the full boost or cut; near it, part of it.',
      diagram: 'In -> [smooth] -> lows;  In - lows = highs;  Out = lows x gain + highs (low shelf)',
    },
    commonMistakes: [
      'Boosting by +12 dB on a loud signal: the boosted part can clip. Turn the sound down before the shelf.',
      'Expecting a sharp change at the Corner: this shelf changes gently over a few octaves. A cut only reaches its full depth well past the Corner (a -15 dB low shelf at 100 Hz is only about -12 dB at 20 Hz).',
    ],
    related: { blocks: ['filter.tilt', 'filter.onepole', 'filter.svf'], lessons: ['u2-l3-tone'] },
  },
  ui: { icon: 'filter' },
};
