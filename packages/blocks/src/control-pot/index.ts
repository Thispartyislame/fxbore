import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';
import { migrateIndexToOneBased } from '../shared/numbering.ts';

export const controlPot: BlockDef = {
  type: 'control.pot',
  version: 2,
  category: 'control',
  title: 'Pot',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'control' }],
  params: [
    {
      id: 'index',
      label: 'Pot number',
      kind: 'number',
      unit: 'none',
      min: 1,
      max: 6,
      default: 1,
      step: 1,
      bindable: false,
      docs: {
        what: 'Which of the six pots on the pedal this block reads. They are Pot 1 to Pot 6, the same as on the Simulator panel.',
        low: 'Pot 1 is the first pot on the pedal.',
        mid: 'Pots 3 and 4 sit in the middle of the row.',
        high: 'Pot 6 is the last pot on the pedal.',
        sensibleRange: 'Any of 1 to 6. Give each important setting its own pot.',
      },
    },
    {
      id: 'taper',
      label: 'Taper',
      kind: 'enum',
      unit: 'none',
      default: 'linear',
      options: [
        { value: 'linear', label: 'Linear' },
        { value: 'log', label: 'Log (audio)' },
        { value: 'antilog', label: 'Reverse log' },
      ],
      bindable: false,
      docs: {
        what: 'How the value changes as you turn the pot: evenly, slowly at first, or quickly at first.',
        low: 'Linear: halfway round gives exactly the halfway value. Good for things like mix.',
        mid: 'Log (audio): changes slowly at the start and faster near the end. Feels natural for volume.',
        high: 'Reverse log: changes fast at the start and slowly near the end. Handy for fine control at the top.',
        sensibleRange: 'Log for volume and gain, linear for most other settings.',
      },
    },
    {
      id: 'min',
      label: 'Minimum',
      kind: 'number',
      unit: 'none',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      bindable: false,
      docs: {
        what: 'The value (0 to 1) you get with the pot turned all the way down (fully left).',
        low: 'A low minimum lets the pot reach all the way down, for example to silence.',
        mid: 'A middle minimum keeps the pot from going too far, so the effect never fully disappears.',
        high: 'If the minimum is higher than the maximum, the pot works backwards.',
        sensibleRange: 'Usually 0. Raise it to stop the pot going somewhere useless.',
      },
    },
    {
      id: 'max',
      label: 'Maximum',
      kind: 'number',
      unit: 'none',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      bindable: false,
      docs: {
        what: 'The value (0 to 1) you get with the pot turned all the way up (fully right).',
        low: 'A low maximum makes the pot gentle: even fully up it changes things only a little.',
        mid: 'A middle maximum gives a useful range without extreme settings.',
        high: 'A high maximum lets the pot reach wild settings. Great for experiments, risky on stage.',
        sensibleRange: 'Usually 1. Lower it to make the pot more precise over a small range.',
      },
    },
    {
      id: 'smooth',
      label: 'Smoothing',
      kind: 'bool',
      unit: 'none',
      default: true,
      bindable: false,
      docs: {
        what: "Uses the chip's smoothed pot reading so fast turns glide instead of jumping in steps.",
        low: 'Off: the raw reading. Fast turns can make small clicks or zipper noise.',
        mid: 'For slow settings like a tone control, either choice sounds the same.',
        high: 'On: turns glide gently. Best for volume, gain and anything you turn while playing.',
        sensibleRange: 'Leave it on unless you need the pot to react instantly.',
      },
    },
    {
      id: 'invert',
      label: 'Invert',
      kind: 'bool',
      unit: 'none',
      default: false,
      bindable: false,
      docs: {
        what: 'Flips the pot so turning it up gives the minimum and turning it down gives the maximum.',
        low: 'Off: turning right goes from Minimum to Maximum, the usual way.',
        mid: 'With the pot in the middle, inverting changes little with a Linear taper.',
        high: 'On: turning right goes from Maximum down to Minimum.',
        sensibleRange: 'Off for most pots. Turn it on when a setting feels backwards.',
      },
    },
  ],
  cost: { instructions: 6, coreRegs: 1 },
  codegen,
  migrate: migrateIndexToOneBased,
  docs: {
    oneLiner:
      'Reads one of the six pots on the pedal (Pot 1 to Pot 6) and turns its position into a number other blocks can use.',
    hearIt: { source: 'guitar-riff' },
    realWorld:
      'The controls you turn on a pedal, often called knobs, are pots (short for potentiometer). Volume, tone, ' +
      'delay time, speed and depth pots all work the same way: the pot position becomes a number that controls ' +
      'part of the effect.',
    tryThis: [
      "Add a Pot and link it to a Gain block's Amount. Turn that pot on the Simulator panel and hear the volume follow.",
      'Switch the Taper between Linear and Log, then sweep the pot. Which one feels more even to your ears?',
      'Set Minimum to 0.5 and listen: the pot can no longer turn the sound all the way down.',
    ],
    underTheHood: {
      concept:
        'The chip reads each pot as a number from 0 (fully left) to 1 (fully right). This block optionally ' +
        'bends that number with a taper curve (log squares it), then scales it to fit between Minimum and ' +
        'Maximum (both between 0 and 1). The block you link it to turns that 0-to-1 number into its own units, ' +
        'like dB or milliseconds.',
      diagram: 'Pot N -> pot reading 0..1 -> taper curve -> scale to min..max -> Out',
    },
    commonMistakes: [
      'Using two Pot blocks with the same Pot number and expecting them to be different pots.',
      'Using a linear taper for volume, so most of the change happens in the first small turn of the pot.',
      "Plugging the Pot's wire into a sound input. Link it to a setting (like Gain Amount) instead.",
    ],
    related: { blocks: ['util.gain'], lessons: ['u1-l4-knobs'] },
  },
  ui: { icon: 'knob' },
};
