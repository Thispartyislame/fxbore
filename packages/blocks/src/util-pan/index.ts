import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const utilPan: BlockDef = {
  type: 'util.pan',
  version: 1,
  category: 'io',
  title: 'Pan & Phase',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [
    { id: 'l', label: 'Left', type: 'audio' },
    { id: 'r', label: 'Right', type: 'audio' },
  ],
  params: [
    {
      id: 'pan',
      label: 'Pan',
      kind: 'number',
      unit: '%',
      min: -100,
      max: 100,
      default: 0,
      step: 1,
      bindable: true,
      docs: {
        what: 'Where the sound sits between the left and right speakers.',
        low: '-100%: only in the left speaker.',
        mid: '0%: in the middle, equally loud in both speakers (each one 3 dB quieter than the input).',
        high: '+100%: only in the right speaker.',
        sensibleRange: '-60% to +60% to place a sound without losing it from one side completely.',
      },
    },
    {
      id: 'invertL',
      label: 'Flip left',
      kind: 'bool',
      unit: 'none',
      default: false,
      bindable: true,
      docs: {
        what: 'Turns the left output upside down (phase invert): every push becomes a pull.',
        low: 'Off: the left output is the right way up.',
        mid: 'On by itself you hear no change in one speaker; the change only shows when sounds are added together.',
        high: 'On: the left output is upside down.',
        sensibleRange: 'Off, unless you are fixing a sound that cancels out when mixed.',
      },
    },
    {
      id: 'invertR',
      label: 'Flip right',
      kind: 'bool',
      unit: 'none',
      default: false,
      bindable: true,
      docs: {
        what: 'Turns the right output upside down (phase invert): every push becomes a pull.',
        low: 'Off: the right output is the right way up.',
        mid: 'With only one side flipped, headphones give a strange "inside your head" feeling.',
        high: 'On: the right output is upside down.',
        sensibleRange: 'Off, unless you are fixing a sound that cancels out when mixed.',
      },
    },
  ],
  // Unbound: up to 22 instructions, 3 core registers. Each invert on a control: +9 (zones, then flip) and a
  // mask register, plus one shared temporary. Everything on controls: 38 and 6.
  cost: { instructions: 38, coreRegs: 6 },
  codegen,
  docs: {
    oneLiner: 'Places the sound between the left and right speakers, and can flip either side upside down.',
    hearIt: { source: 'guitar-riff', params: { pan: -70 } },
    realWorld:
      'Every mixing desk has a pan knob for each instrument, and stereo pedalboards use panning to spread ' +
      'effects across two amps. The phase flip fixes sounds that cancel out when two microphones or amps are mixed.',
    tryThis: [
      'Wear headphones and move Pan from -100% to +100%. Hear the riff travel from your left ear to your right.',
      'Link Pan to an LFO at 0.5 Hz: the sound swings slowly from side to side, an "auto-pan".',
      'Set Pan to 0% and turn on Flip right. In headphones the sound seems to come from inside your head; on one mono speaker it vanishes.',
    ],
    underTheHood: {
      concept:
        'The block makes two copies of the sound, one for each side, and turns each down by a different ' +
        'amount. The amounts follow an "equal power" rule, so the sound stays equally loud as it moves: in the ' +
        'middle each side gets about 71% (3 dB down). Flipping a side multiplies it by minus one.',
      diagram:
        'In -> x left amount (x -1 if flipped) -> Left;  In -> x right amount (x -1 if flipped) -> Right',
    },
    commonMistakes: [
      'Expecting the sound to get louder when panned to one side: equal-power panning keeps the total loudness the same.',
      'Flipping one side and then mixing both sides into one speaker: the two halves cancel and the sound disappears.',
    ],
    related: { blocks: ['time.pingpong', 'util.gain', 'control.lfo'], lessons: [] },
  },
  ui: { icon: 'mixer' },
};
