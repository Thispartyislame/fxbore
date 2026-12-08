import type { BlockDef } from '@fxstudio/contracts';
import { codegen, DC_FREQ_MAX, DC_FREQ_MIN } from './codegen.ts';

export const filterDcblock: BlockDef = {
  type: 'filter.dcblock',
  version: 1,
  category: 'filter',
  title: 'DC Blocker',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'freq',
      label: 'Cutoff',
      kind: 'number',
      unit: 'Hz',
      min: DC_FREQ_MIN,
      max: DC_FREQ_MAX,
      default: 10,
      step: 1,
      bindable: true,
      docs: {
        what: 'Below this pitch the block removes the sound. It is set far below any note you can play.',
        low: '5 Hz: removes only the steady offset and leaves every note untouched.',
        mid: '10 to 20 Hz: also removes very slow wobbles and thumps you feel more than hear.',
        high: '80 Hz: starts to thin out the lowest bass notes a little.',
        sensibleRange:
          '5 to 20 Hz. It is a clean-up tool, not a tone control. On a pot the chip works the filter out from a close fit (within 0.02% of the shown frequency).',
      },
    },
  ],
  // Unbound: 6 instructions, 2 core registers. Cutoff on a control: 13 and 3.
  cost: { instructions: 13, coreRegs: 3 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Removes a steady push that sits under your sound, so it stays centred around zero.',
    hearIt: { source: 'bass-note', params: { freq: 10 } },
    realWorld:
      'Almost every digital effect has a DC blocker hidden inside it. It sits after distortion that bends ' +
      'the wave unevenly, inside echo and reverb feedback loops, and at the output of a pedal to protect ' +
      'the next one in the chain.',
    tryThis: [
      'Put a DC Blocker after a Drive block and compare: the sound is the same, but the meters sit evenly.',
      'Set Cutoff to 80 Hz and play the lowest string. Hear the deepest part of the note get a little weaker.',
      'Place it inside a feedback loop (after the Echo, before the Mixer) to stop slow build-ups.',
    ],
    underTheHood: {
      concept:
        'Sound is a wave that swings above and below zero. Some effects push the whole wave up or down a bit, ' +
        'which you cannot hear but which eats headroom and makes clicks when you switch. The block keeps a very ' +
        'slow running average of the input (the push) and subtracts it, which is a one-pole high-pass filter ' +
        'with a very low cutoff.',
      diagram: 'In -> [slow average] -> avg;  In - avg -> Out',
    },
    commonMistakes: [
      'Expecting to hear a change: on a clean guitar a DC blocker should sound like nothing at all.',
      'Using a high cutoff as a bass cut. Use the Tone Filter in high-pass mode for that.',
    ],
    related: { blocks: ['filter.onepole', 'dyn.drive'], lessons: [] },
  },
  ui: { icon: 'filter' },
};
