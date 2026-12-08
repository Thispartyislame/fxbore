import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';
import { TAP_LONGEST_DEFAULT_MS, TAP_LONGEST_MAX_MS, TAP_LONGEST_MIN_MS } from '../shared/tap.ts';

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
      min: TAP_LONGEST_MIN_MS,
      max: TAP_LONGEST_MAX_MS,
      default: TAP_LONGEST_DEFAULT_MS,
      step: 1,
      bindable: false,
      docs: {
        what: 'The slowest tapping this block measures. Taps further apart than this count as this long; taps more than twice as far apart start a new count.',
        low: '50 to 500 ms: only quick taps count, good for short rhythmic effects.',
        mid: '2000 ms (the default): tempos down to 30 taps a minute, enough for any echo or wobble on the beat.',
        high: 'Up to 20 s: very slow taps for slow swells, for example a wobble that takes 10 seconds per cycle.',
        sensibleRange:
          'Leave it at 2000 ms. A Delay or a Speed linked to it stops at its own longest or slowest setting anyway.',
      },
    },
  ],
  cost: { instructions: 5, coreRegs: 1 },
  codegen,
  docs: {
    oneLiner: 'Measures the time between two taps on the tap switch so effects can follow your tempo.',
    hearIt: { source: 'drum-beat' },
    realWorld:
      'Tap tempo is a must on echo pedals for live playing: tap along with the drummer and the echoes land ' +
      'on the beat. Some tremolo and modulation pedals use it to sync their speed to the song.',
    tryThis: [
      "Link Tap Tempo to a Delay's Time, tap twice on the tap switch and hear the echo follow your taps. Tap faster and the echoes come quicker.",
      "Link it to a Tremolo's Speed: the volume pulses once per tap. Tap faster and it speeds up.",
      'Tap slowly, then quickly, and listen to the spacing change.',
    ],
    underTheHood: {
      concept:
        'The chip counts how many samples pass between two taps on the tap switch and handles the switch ' +
        'bounce for you. This block divides that count by the Longest time, giving a number from 0 to 1. A ' +
        'time setting linked to it (like Delay Time) becomes exactly the time between your taps; a speed ' +
        'setting in Hz makes one cycle per tap, which takes a divide (the chip does it with LOG2 and EXP2). ' +
        'Both stop at the ends of the setting. Other settings move across their range as the taps get slower.',
      diagram: 'tap switch -> [chip tap counter] -> samples between taps -> (/ Longest time) -> Out (0..1)',
    },
    commonMistakes: [
      'Tapping slower than Longest time: the result stops at the slowest. More than twice as slow, and the chip waits for a new pair of taps.',
      'Tapping only once: the chip needs two taps to measure a tempo. Until then, times sit at their shortest and speeds at their slowest.',
    ],
    related: { blocks: ['time.delay', 'control.switch'], lessons: [] },
  },
  ui: { icon: 'tap' },
};
