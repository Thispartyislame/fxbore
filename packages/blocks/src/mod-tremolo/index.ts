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
        sensibleRange:
          '2 to 8 Hz. Try matching it to the beat of the song. Link it to Tap Tempo and it makes one wobble per tap: tap faster and it speeds up.',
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
        sensibleRange: '30 to 80%. With Shape on Square, 100% switches the sound fully off and on.',
      },
    },
    {
      id: 'shape',
      label: 'Shape',
      kind: 'enum',
      unit: 'none',
      default: 'sine',
      options: [
        { value: 'sine', label: 'Smooth (sine)' },
        { value: 'square', label: 'Square (fast on/off)' },
      ],
      bindable: true,
      docs: {
        what: 'How the volume moves: a smooth wave up and down, or a quick chop between two levels.',
        low: 'Smooth (sine): the volume glides down and back up, a soft, wavy pulse.',
        mid: 'Put Shape on a switch to flip between a soft pulse and a hard chop while you play.',
        high: 'Square (fast on/off): the sound is full for half of each beat and cut for the other half. At 100% Depth it goes silent, like flicking a switch on and off very fast. Each change takes about 2 thousandths of a second, so it chops without clicking.',
        sensibleRange:
          'Smooth for a vintage amp feel; Square with Depth near 100% for a choppy, stuttering rhythm.',
      },
    },
  ],
  // Unbound: 7 (Smooth) or 14 (Square: the 2 ms edge easing is 8 of them) instructions. Shape on a control computes
  // both: up to 34 with Speed and Depth bound too, 6 registers (ADR-028).
  cost: { instructions: 34, coreRegs: 6, sineLfos: 1 },
  codegen,
  docs: {
    oneLiner: 'Makes the volume pulse up and down, like a fast wobbling volume knob.',
    hearIt: { source: 'guitar-chords', params: { rate: 5, depth: 70 } },
    realWorld:
      'Tremolo was one of the first effects ever built into guitar amps. It shows up in surf, rockabilly, ' +
      'blues and indie music, and fast, deep tremolo is used for choppy, rhythmic parts.',
    tryThis: [
      'Set Depth to 100% and Speed to 8 Hz. Hear the sound dip to silence and come back.',
      'Set Speed to 1 Hz and Depth to 40% for a slow, wave-like swell.',
      'Set Shape to Square, Depth to 100% and Speed to 5 Hz: the sound chops hard on and off.',
    ],
    underTheHood: {
      concept:
        'An LFO (low-frequency oscillator) is a slow wave that goes up and down a few times per second. This ' +
        'block uses the wave to turn the volume down a little and back up again, over and over. Depth sets how ' +
        'far down it goes; Speed sets how fast the wave moves. Shape Square only looks at whether the wave is ' +
        'below or above the middle: below, the volume drops by Depth; above, it is full. That makes an on/off ' +
        'chop with the off and on halves the same length. Each jump is smoothed over about 2 milliseconds, ' +
        'because a volume change that happens all at once is heard as a click.',
      diagram:
        'LFO wave -> (smooth, or square: below the middle?) -> (depth) -> volume;  In -> (x volume) -> Out',
    },
    commonMistakes: [
      'Depth at 0% and wondering why nothing happens.',
      'A very high Speed with full Depth can sound like a buzzing or ringing tone instead of a pulse.',
      'Expecting Square to cut in an instant. Each on/off change is smoothed over about 2 milliseconds so it ' +
        "doesn't click. At very high Speed the chop starts to sound rounder for that reason.",
    ],
    related: { blocks: ['control.lfo', 'util.gain'], lessons: ['u2-l1-tremolo'] },
  },
  ui: { icon: 'tremolo' },
};
