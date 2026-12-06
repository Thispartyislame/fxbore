import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const ioOutput: BlockDef = {
  type: 'io.output',
  version: 1,
  category: 'io',
  title: 'Output',
  inputs: [
    { id: 'l', label: 'Left', type: 'audio' },
    { id: 'r', label: 'Right', type: 'audio' },
  ],
  outputs: [],
  params: [],
  cost: { instructions: 2 },
  codegen,
  docs: {
    oneLiner: 'Sends your finished sound out of the pedal to the amp or speakers.',
    hearIt: { source: 'guitar-clean-loop' },
    realWorld:
      'This is the output jack of a pedal. Whatever arrives here is what the audience hears. Stereo pedals ' +
      'have two outputs so delays and choruses can spread across a wide space.',
    tryThis: [
      'Wire the Input to only the Left output, then only the Right. Listen with headphones to hear the sound move.',
      'Put a Gain block between Input and Output and turn it down. The Output plays whatever reaches it.',
    ],
    underTheHood: {
      concept:
        "Once per sample, this block copies the numbers on its two wires into the chip's output registers. " +
        'A converter turns those numbers back into a voltage that your amp can play. If nothing is wired in, ' +
        'it sends zero, which is silence.',
      diagram: 'Left / Right wires -> Output block -> OUT0 / OUT1 -> [converter] -> output jack',
    },
    commonMistakes: [
      'Having no Output block at all: the patch runs but you hear nothing.',
      'Making the sound too loud before the Output. Numbers above the maximum get chopped off, which sounds harsh and crackly (clipping).',
    ],
    related: {
      blocks: ['io.input', 'util.gain'],
      lessons: ['u1-l1-signal-path', 'u1-l2-gain', 'u1-l3-clipping'],
    },
  },
  ui: { icon: 'output' },
};
