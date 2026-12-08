import type { BlockDef } from '@fxstudio/contracts';
import { codegen, GAIN_MAX_DB, GAIN_MIN_DB } from './codegen.ts';

export const utilGain: BlockDef = {
  type: 'util.gain',
  version: 1,
  category: 'io',
  title: 'Gain',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'amount',
      label: 'Amount',
      kind: 'number',
      unit: 'dB',
      min: GAIN_MIN_DB,
      max: GAIN_MAX_DB,
      default: 0,
      step: 0.1,
      taper: 'linear',
      bindable: true,
      docs: {
        what: 'How much louder or quieter the sound gets. 0 dB means no change; negative numbers turn it down, positive numbers turn it up.',
        low: 'Around -40 dB and below the sound is barely there, like turning a volume knob almost all the way off.',
        mid: 'Near 0 dB the sound passes through unchanged. -6 dB is about half as loud in signal level.',
        high: 'Above 0 dB the sound gets louder. Push too far and loud notes hit the ceiling and crackle (clipping).',
        sensibleRange: '-20 dB to +6 dB for most uses; leave a little room below the top to avoid clipping.',
      },
    },
  ],
  // 3 with a fixed Amount (a boost); 6 when Amount follows a control (EXP2 gain, see codegen.ts).
  cost: { instructions: 6, coreRegs: 1 },
  codegen,
  docs: {
    oneLiner: 'Turns the sound up or down, like a volume knob.',
    hearIt: { source: 'guitar-riff', params: { amount: -12 } },
    realWorld:
      'Every pedal has gain somewhere. A clean boost is just a gain stage, volume pedals are a gain controlled ' +
      'by your foot, and level knobs on drive and delay pedals are gain blocks at the end of the chain.',
    tryThis: [
      'Set Amount to -12 dB and switch the block on and off. Notice how the sound gets quieter but keeps its tone.',
      'Bind Amount to a pot and sweep it slowly while the loop plays. You just built a volume pedal. ' +
        'Notice that each bit of turning changes the loudness by the same amount, wherever the pot is.',
      'Set Amount to +12 dB on a loud loop and listen for crackle on the strongest notes. That is clipping.',
    ],
    underTheHood: {
      concept:
        'Each sample is multiplied by one number. Decibels (dB) are a way of describing that number that ' +
        'matches how our ears hear loudness: every -6 dB roughly halves the signal, every +6 dB roughly ' +
        'doubles it. The app converts your dB setting into the multiplier, so the chip only does one ' +
        'multiply per sample. When a pot or another control sets Amount, the chip turns the dB value into ' +
        'the multiplier itself, a few instructions per sample, so the pot moves the loudness in even dB steps.',
      diagram: 'In -> (x amount) -> Out',
    },
    commonMistakes: [
      'Adding gain at the start and again at the end until the signal clips. Check levels after each stage.',
      'Expecting gain to change the tone. It only changes loudness; use a filter for tone.',
      'Setting Amount to -60 dB and thinking the patch is broken. That is nearly silent on purpose.',
      'Putting Amount on a pot and turning it all the way up. On a pot, Amount covers the whole -60 to +12 dB, ' +
        'so the top of the pot is a +12 dB boost that can clip. "No change" (0 dB) is about five-sixths of the ' +
        'way up. To make the top of the pot "as loud as before", set the pot range to end at 0 dB.',
    ],
    related: { blocks: ['control.pot', 'io.input', 'io.output'], lessons: ['u1-l2-gain', 'u1-l3-clipping'] },
  },
  ui: { icon: 'gain' },
};
