import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const controlTap: BlockDef = {
  type: 'control.tap',
  version: 1,
  category: 'control',
  title: 'Tap Tempo',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'control' }],
  params: [
    {
      id: 'range',
      label: 'Longest time',
      kind: 'number',
      unit: 'ms',
      min: 50,
      max: 680,
      default: 600,
      step: 1,
      bindable: false,
      docs: {
        what: 'The tap time that counts as "full". Taps slower than this are treated as this long.',
        low: '50 to 200 ms: only very fast taps are measured, good for short rhythmic effects.',
        mid: '300 to 500 ms: covers most song tempos for quarter-note echoes.',
        high: '600 ms and up: slow tempos too; set it to match the longest Delay time you use.',
        sensibleRange: 'Set it to the same value as the Delay Time maximum you link it to (600 ms).',
      },
    },
  ],
  cost: { instructions: 5, coreRegs: 1 },
  codegen,
  docs: {
    oneLiner: 'Measures the time between two taps on the tap switch so effects can follow your tempo.',
    hearIt: { source: 'guitar-clean-loop' },
    realWorld:
      'Tap tempo is a must on echo pedals for live playing: tap along with the drummer and the echoes land ' +
      'on the beat. Some tremolo and modulation pedals use it to sync their speed to the song.',
    tryThis: [
      "Link Tap Tempo to a Delay's Time, tap twice on the tap switch and hear the echo follow your taps.",
      'Tap slowly, then quickly, and listen to the echo spacing change.',
    ],
    underTheHood: {
      concept:
        'The chip counts how many samples pass between two taps on the tap switch and handles the switch ' +
        'bounce for you. This block divides that count by the Longest time, giving a number from 0 to 1 that ' +
        'other blocks scale into their own units, like milliseconds of delay.',
      diagram: 'tap switch -> [chip tap counter] -> samples between taps -> (/ Longest time) -> Out (0..1)',
    },
    commonMistakes: [
      'Tapping slower than Longest time: the result stops at the maximum.',
      'Tapping only once: the chip needs two taps to measure a tempo.',
    ],
    related: { blocks: ['time.delay', 'control.switch'], lessons: [] },
  },
  ui: { icon: 'tap' },
};
