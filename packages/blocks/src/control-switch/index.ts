import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';
import { migrateIndexToOneBased } from '../shared/numbering.ts';

export const controlSwitch: BlockDef = {
  type: 'control.switch',
  version: 2,
  category: 'control',
  title: 'Switch',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'logic' }],
  params: [
    {
      id: 'index',
      label: 'Switch number',
      kind: 'number',
      unit: 'none',
      min: 1,
      max: 5,
      default: 1,
      step: 1,
      bindable: false,
      docs: {
        what: 'Which of the five footswitches this block reads. They are numbered 1 to 5, the same as on the Simulator panel.',
        low: 'Switch 1 is the first user switch.',
        mid: 'Switch 3 is the middle one.',
        high: 'Switch 5 is the last user switch.',
        sensibleRange: 'Any of 1 to 5. The bypass and tap switches are separate and not used here.',
      },
    },
    {
      id: 'mode',
      label: 'Mode',
      kind: 'enum',
      unit: 'none',
      default: 'momentary',
      options: [
        { value: 'momentary', label: 'Momentary (on while held)' },
        { value: 'toggle', label: 'Toggle (press on, press off)' },
      ],
      bindable: false,
      docs: {
        what: 'Whether the switch is on only while you hold it, or flips on and off with each press.',
        low: 'Momentary: on while your foot is down, off when you lift it. Good for quick bursts.',
        mid: 'Either mode reads the same switch; only the on/off behaviour changes.',
        high: 'Toggle: press once for on, press again for off. Good for choosing between two sounds.',
        sensibleRange: 'Toggle for mode changes, momentary for effects you only want for a moment.',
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
        what: 'Swaps on and off, so the output is on when the switch is off.',
        low: 'Off: pressing (or toggling on) gives on.',
        mid: 'Use it when a switch seems to work backwards on your pedal.',
        high: 'On: pressing (or toggling on) gives off.',
        sensibleRange: 'Off, unless the switch feels backwards.',
      },
    },
  ],
  cost: { instructions: 9, coreRegs: 2 }, // toggle + invert
  codegen,
  migrate: migrateIndexToOneBased,
  docs: {
    oneLiner: 'Reads a footswitch and gives an on/off signal you can use to change your sound.',
    hearIt: { source: 'guitar-riff', params: { mode: 'toggle' } },
    realWorld:
      'Multi-mode pedals use extra footswitches to jump between settings, turn on a boost, hold a sound ' +
      '(freeze), or pick between two echo times. Momentary switches are used for quick stutters and swells.',
    tryThis: [
      "Link a Switch to a Mixer's Mix so pressing it brings in the echo, then let go to remove it.",
      'Set Mode to Toggle and use it to swap between two Gain levels, like a solo boost.',
    ],
    underTheHood: {
      concept:
        'The chip watches each footswitch and cleans up the bouncy contact (debouncing). This block reads that ' +
        'clean on/off bit and turns it into a number: 0 for off, and the largest value for on. In toggle mode ' +
        'it remembers its state between samples and flips it each time it sees a new press.',
      diagram: 'footswitch -> [debounce] -> SWITCH bit -> (momentary or toggle) -> Out (0 or 1)',
    },
    commonMistakes: [
      'Expecting toggle behaviour while Mode is Momentary: the effect stops as soon as you lift your foot.',
      'Using the same switch number in two blocks and expecting two different switches.',
    ],
    related: { blocks: ['util.mixer', 'control.pot'], lessons: [] },
  },
  ui: { icon: 'switch' },
};
