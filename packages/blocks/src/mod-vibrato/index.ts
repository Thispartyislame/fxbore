import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MAX, RATE_MIN } from '../shared/lfo.ts';
import { codegen, VIB_DEPTH_MAX_MS, VIB_DEPTH_MIN_MS } from './codegen.ts';

export const modVibrato: BlockDef = {
  type: 'mod.vibrato',
  version: 1,
  category: 'modulation',
  title: 'Vibrato',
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
        what: 'How many times per second the pitch bends up and back down.',
        low: 'Under 2 Hz: a slow, seasick drift, like a warped record.',
        mid: '4 to 7 Hz: like a singer holding a note with vibrato.',
        high: 'Above 10 Hz: a fast, buzzy flutter.',
        sensibleRange:
          '3 to 8 Hz. Link it to Tap Tempo and it makes one wobble per tap: tap faster and it speeds up.',
      },
    },
    {
      id: 'depth',
      label: 'Depth',
      kind: 'number',
      unit: 'ms',
      min: VIB_DEPTH_MIN_MS,
      max: VIB_DEPTH_MAX_MS,
      default: 1,
      step: 0.1,
      bindable: true,
      docs: {
        what: 'How far the pitch bends. It is set as the longest delay the block swings to, in milliseconds.',
        low: '0.1 to 0.5 ms: a subtle shimmer that is hard to pick out.',
        mid: '1 ms at 5 Hz: the pitch bends about a quarter of a semitone each way, a clear vibrato.',
        high: '3 to 5 ms: a strong, out-of-tune warble, more so at high Speed.',
        sensibleRange: '0.5 to 2 ms.',
      },
    },
  ],
  // Unbound: up to 6 instructions. Depth on a control: +4, line sized for 5 ms.
  cost: { instructions: 11, coreRegs: 1, delayWords: 242, sineLfos: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes the pitch wobble up and down, like a singer holding a long note.',
    hearIt: { source: 'guitar-note', params: { rate: 5, depth: 1.5 } },
    realWorld:
      'Vibrato pedals and the vibrato channel on some old amps bend the pitch for a warm, wavering sound. It ' +
      'is used on clean chords in soul, surf and indie music, and slow, deep vibrato gives a lo-fi, ' +
      'warped-tape feel.',
    tryThis: [
      'Set Speed to 6 Hz and Depth to 1 ms, then play a long note and listen to it waver.',
      'Turn Speed down to 1 Hz and Depth up to 4 ms for a slow, seasick, warped-tape sound.',
      'Mix the Vibrato output with the dry sound in a Mixer at 50%: it turns into a chorus.',
    ],
    underTheHood: {
      concept:
        'The block keeps the last few milliseconds of sound in memory and plays it back with a delay that ' +
        'smoothly grows and shrinks, steered by an LFO. While the delay grows, the sound is stretched and its ' +
        'pitch drops; while it shrinks, the sound is squeezed and its pitch rises. Only the delayed copy comes ' +
        'out, so you hear the pitch move.',
      diagram: 'In -> [delay line, read point moved by LFO] -> Out',
    },
    commonMistakes: [
      'Too much Depth at a high Speed sounds badly out of tune, not musical.',
      'Expecting a chorus: vibrato has no dry sound. Mix it with the dry signal to get a chorus.',
    ],
    related: { blocks: ['mod.chorus', 'util.mixer', 'control.lfo'], lessons: [] },
  },
  ui: { icon: 'chorus' },
};
