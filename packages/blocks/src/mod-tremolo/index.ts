import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MAX, RATE_MIN } from '../shared/lfo.ts';
import { codegen } from './codegen.ts';

export const modTremolo: BlockDef = {
  type: 'mod.tremolo',
  version: 1,
  category: 'modulation',
  title: 'Tremolo',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'rate',
      label: 'Speed',
      kind: 'number',
      unit: 'Hz',
      min: RATE_MIN,
      max: RATE_MAX,
      default: 5,
      step: 0.05,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How many times per second the volume dips and comes back.',
        low: 'Under 2 Hz: a slow, gentle swell, like waves.',
        mid: '4 to 7 Hz: the classic amp tremolo pulse.',
        high: 'Above 12 Hz: a fast flutter that starts to sound like a buzz.',
        sensibleRange: '2 to 8 Hz. Try matching it to the beat of the song.',
      },
    },
    {
      id: 'depth',
      label: 'Depth',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 60,
      step: 1,
      bindable: true,
      docs: {
        what: 'How far the volume dips on each pulse.',
        low: 'Under 20%: a subtle shimmer you feel more than hear.',
        mid: 'Around 50%: a clear, musical pulse.',
        high: 'Near 100%: the sound chops all the way to silence, a choppy stutter.',
        sensibleRange: '30 to 80%.',
      },
    },
  ],
  cost: { instructions: 9, coreRegs: 1, sineLfos: 1 },
  codegen,
  docs: {
    oneLiner: 'Makes the volume pulse up and down, like a fast wobbling volume knob.',
    hearIt: { source: 'guitar-clean-loop', params: { rate: 5, depth: 70 } },
    realWorld:
      'Tremolo was one of the first effects ever built into guitar amps. It shows up in surf, rockabilly, ' +
      'blues and indie music, and fast, deep tremolo is used for choppy, rhythmic parts.',
    tryThis: [
      'Set Depth to 100% and Speed to 8 Hz. Hear the sound chop on and off.',
      'Set Speed to 1 Hz and Depth to 40% for a slow, wave-like swell.',
      'Link Speed to a Pot so you can speed the pulse up and slow it down while you play.',
    ],
    underTheHood: {
      concept:
        'An LFO (low-frequency oscillator) is a slow wave that goes up and down a few times per second. This ' +
        'block uses the wave to turn the volume down a little and back up again, over and over. Depth sets how ' +
        'far down it goes; Speed sets how fast the wave moves.',
      diagram: 'LFO wave -> (depth) -> volume control;  In -> (x volume) -> Out',
    },
    commonMistakes: [
      'Depth at 0% and wondering why nothing happens.',
      'A very high Speed with full Depth can sound like a buzzing or ringing tone instead of a pulse.',
    ],
    related: { blocks: ['control.lfo', 'util.gain'], lessons: ['u2-l1-tremolo'] },
  },
  ui: { icon: 'tremolo' },
};
