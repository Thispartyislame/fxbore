import type { BlockDef } from '@fxstudio/contracts';
import { codegen, FREQ_MAX, FREQ_MIN } from './codegen.ts';

export const filterOnepole: BlockDef = {
  type: 'filter.onepole',
  version: 1,
  category: 'filter',
  title: 'Tone Filter',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'mode',
      label: 'Type',
      kind: 'enum',
      unit: 'none',
      default: 'lowpass',
      options: [
        { value: 'lowpass', label: 'Low-pass (darker)' },
        { value: 'highpass', label: 'High-pass (thinner)' },
      ],
      bindable: true,
      docs: {
        what: 'Low-pass keeps the low sounds and removes the highs. High-pass does the opposite.',
        low: 'Low-pass: removes fizz and sharpness, like turning a tone knob down.',
        mid: 'Pick one: the filter type does not have an in-between setting.',
        high: 'High-pass: removes rumble and boom, making the sound thinner and brighter.',
        sensibleRange: 'Low-pass for taming harsh drive, high-pass for cleaning up muddy low end.',
      },
    },
    {
      id: 'freq',
      label: 'Cutoff',
      kind: 'number',
      unit: 'Hz',
      min: FREQ_MIN,
      max: FREQ_MAX,
      default: 2000,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'The pitch where the filter starts to cut. Sounds on the far side of it get quieter.',
        low: 'Low-pass at 200 to 500 Hz sounds dark and muffled, like through a wall.',
        mid: 'Around 1000 to 3000 Hz the change is gentle, like a normal tone knob.',
        high: 'Low-pass above 8000 Hz barely changes anything; high-pass up there leaves only fizz.',
        sensibleRange: '500 to 5000 Hz for low-pass tone control, 80 to 300 Hz for high-pass clean-up.',
      },
    },
  ],
  // Unbound: up to 9 instructions, 3 core registers. Mode and Cutoff on controls: 25 and 6 (ADR-030: +7 and +2,
  // so the high-pass keeps its own -3 dB coefficient when Mode is on a control).
  cost: { instructions: 25, coreRegs: 6 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes the sound darker or thinner by turning down the highs or the lows.',
    hearIt: { source: 'guitar-chords', params: { mode: 'lowpass', freq: 600 } },
    realWorld:
      'The tone knob on almost every drive and fuzz pedal is a simple filter like this one. Amp tone stacks, ' +
      'the "warmth" control on delays and the low-cut switch on acoustic preamps work the same way.',
    tryThis: [
      'Set Type to Low-pass and sweep Cutoff from 20000 Hz down to 300 Hz. Hear the sound get darker and darker.',
      'Put this filter after a Drive block with Cutoff around 3000 Hz. The harsh fizz goes away.',
      'Switch to High-pass at 200 Hz and listen to the low strings: they lose their boom.',
    ],
    underTheHood: {
      concept:
        'Each sample, the filter moves its output a small step towards the input: y = y + k * (x - y). A small ' +
        'step (low k) means the output can only follow slow changes, which are the low notes, so highs are ' +
        'smoothed away. Subtracting that smooth version from the input leaves only the highs (high-pass).',
      diagram: 'In -> (step towards input by k) -> low-pass Out;  In - low-pass -> high-pass Out',
    },
    commonMistakes: [
      'Setting a low-pass cutoff so low that the guitar sounds like it is under a blanket.',
      'Expecting a steep cut: a one-pole filter cuts gently, so very loud highs still come through a little.',
    ],
    related: { blocks: ['dyn.drive', 'util.mixer'], lessons: ['u2-l3-tone'] },
  },
  ui: { icon: 'filter' },
};
