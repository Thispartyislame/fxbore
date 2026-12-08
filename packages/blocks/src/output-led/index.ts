import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const outputLed: BlockDef = {
  type: 'output.led',
  version: 1,
  category: 'output',
  title: 'LED',
  inputs: [],
  outputs: [],
  params: [
    {
      id: 'led',
      label: 'Light',
      kind: 'number',
      unit: 'none',
      min: 1,
      max: 2,
      default: 1,
      step: 1,
      bindable: false,
      docs: {
        what: 'Which of the two lights on the pedal this block turns on and off. They are numbered 1 and 2, the same as on the Simulator panel.',
        low: 'Light 1: the first of the two lights.',
        mid: 'Only two lights exist, so there is no middle one. Each needs its own LED block.',
        high: 'Light 2: the second light.',
        sensibleRange:
          'Light 1 or 2. Give each LED block its own light: if two blocks drive the same light, the one that runs last wins.',
      },
    },
    {
      id: 'mode',
      label: 'Mode',
      kind: 'enum',
      unit: 'none',
      default: 'follow',
      options: [
        { value: 'follow', label: 'Follow a signal' },
        { value: 'tap', label: 'Blink with the tap tempo' },
      ],
      bindable: true,
      docs: {
        what: 'Whether the light follows the Signal setting, or blinks in time with the beat you tap in.',
        low: 'Follow a signal: the light is on while the Signal is at or above the Turn-on point. Link Signal to a switch, a pot or a wobble (LFO).',
        mid: 'Either way the light only shows something; it never changes the sound.',
        high: 'Blink with the tap tempo: tap the Tap button twice and the light blinks once per tap, starting again each time you tap. Tap faster and it blinks faster.',
        sensibleRange:
          'Follow a signal to show a switch or a wobble; Blink with the tap tempo for echo pedals.',
      },
    },
    {
      id: 'signal',
      label: 'Signal',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 100,
      bindable: true,
      docs: {
        what: 'What the light shows when Mode is Follow a signal. Link it to a footswitch, a pot or a wobble (LFO), or wire a block into it. On its own it is a fixed value: the light just stays on or off. Not used when blinking with the tap tempo.',
        low: '0%: below the Turn-on point, so the light is off.',
        mid: 'Linked to a wobble (LFO), the light blinks at the wobble speed: on for the top half, off for the bottom half.',
        high: '100%: at or above the Turn-on point, so the light is on.',
        sensibleRange: 'Leave it at 100% to check the light works, then link it to whatever you want to see.',
      },
    },
    {
      id: 'threshold',
      label: 'Turn-on point',
      kind: 'number',
      unit: '%',
      min: 1,
      max: 99,
      default: 50,
      bindable: true,
      docs: {
        what: 'How high the Signal has to be before the light comes on. Once on, it stays on until the Signal drops a little below this point (about 1.6%), so a knob resting right on it does not make the light flicker.',
        low: '1 to 20%: the light comes on as soon as the signal rises a little. With a wobble it is on most of the time.',
        mid: '50%: on for the top half of the signal, off for the bottom half. A switch is on above it, off below.',
        high: '80 to 99%: the light only comes on near the very top. With a wobble you get short flashes.',
        sensibleRange: '50% for switches and wobbles; higher for short flashes.',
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
        what: 'Swaps on and off, so the light is on exactly when it would have been off.',
        low: 'Off: the light is on when the signal is high (or in the first half of each beat).',
        mid: 'Use it when a light seems backwards, for example on a pedal that wires its lights the other way round.',
        high: 'On: the light is on when the signal is low (or in the second half of each beat).',
        sensibleRange: 'Off, unless the light works backwards on your pedal.',
      },
    },
  ],
  // Unbound worst case (tap mode, inverted): 17 instructions, 3 core registers. Mode on a control: both modes
  // run and one is picked. Follow mode on a control has a 1/64 hysteresis (+4 or +5 instructions, +1 register):
  // with Mode, Signal and Turn-on point all on controls, 32 and 6 (33 inverted).
  cost: { instructions: 33, coreRegs: 6 },
  codegen,
  docs: {
    oneLiner:
      'Turns one of the two lights on the pedal on and off, to show a switch, a wobble or the tapped beat.',
    hearIt: { source: 'guitar-riff', params: { mode: 'follow', signal: 100 } },
    realWorld:
      'Almost every pedal has a light. Echo pedals blink it in time with the tapped beat so you can see the ' +
      'tempo, wobbly effects flash it at the wobble speed, and pedals with two sounds light it to show which ' +
      'one is on.',
    tryThis: [
      'Set Mode to Blink with the tap tempo, then press Tap a few times on the Simulator panel and watch light 1 follow your beat.',
      'Link Signal to a wobble (LFO) at 2 Hz and watch the light flash twice a second. Raise the Turn-on point for shorter flashes.',
      'Add a Switch block in Toggle mode, wire it into Signal, and use light 2 to show when your second sound is on.',
    ],
    underTheHood: {
      concept:
        'The chip has two output pins for lights, and a program can only set each one fully on or fully off. ' +
        'Every sample this block works out a yes-or-no answer (is the signal above the turn-on point? are we ' +
        'in the first half of the beat?) and copies that answer to the pin with the SET instruction. For the ' +
        'tap tempo it counts samples: the chip measures how many samples lie between your taps, and the light ' +
        'stays on until the count reaches half of that, then off until the next beat. Each tap restarts the count.',
      diagram:
        'Signal -> [above the turn-on point?] -> light pin;  tap tempo -> [sample counter] -> light pin',
    },
    commonMistakes: [
      'Expecting the light to change the sound: it never does. Use it to show what the sound is doing.',
      'Using two LED blocks for the same light: they fight, and the one that runs last wins. Give each its own light.',
      'Choosing Blink with the tap tempo and not tapping, or tapping slower than one tap every 2 seconds: the chip starts over after a long gap, so the light stays off until two taps come close enough together.',
    ],
    related: { blocks: ['control.lfo', 'control.switch', 'control.tap'], lessons: [] },
  },
  ui: { icon: 'led' },
};
