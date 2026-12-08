import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MAX, RATE_MIN } from '../shared/lfo.ts';
import { codegen, DEPTH_MAX_MS } from './codegen.ts';

export const modChorus: BlockDef = {
  type: 'mod.chorus',
  version: 1,
  category: 'modulation',
  title: 'Chorus',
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
      default: 0.8,
      step: 0.05,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How fast the chorus sweeps its tiny pitch wobble.',
        low: 'Under 0.5 Hz: a slow, lush swirl.',
        mid: 'Around 1 Hz: the classic shimmering chorus.',
        high: 'Above 4 Hz: a fast warble, closer to vibrato.',
        sensibleRange:
          '0.3 to 2 Hz. Link it to Tap Tempo and it makes one sweep per tap: tap faster and it speeds up.',
      },
    },
    {
      id: 'depth',
      label: 'Depth',
      kind: 'number',
      unit: 'ms',
      min: 1,
      max: DEPTH_MAX_MS,
      default: 5,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'How far the copy of your sound drifts out of time, which sets how strong the wobble is.',
        low: '1 to 3 ms: a gentle thickening, like two guitars playing together.',
        mid: '4 to 8 ms: a clear, wide chorus.',
        high: 'Above 12 ms: a seasick, out-of-tune wobble.',
        sensibleRange: '3 to 8 ms.',
      },
    },
    {
      id: 'mix',
      label: 'Mix',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of the wobbly copy you hear compared with your original sound.',
        low: 'Under 20%: only a hint of movement.',
        mid: '50%: the strongest chorus, original and copy equally loud.',
        high: '100%: only the wobbly copy, which sounds like vibrato (pitch wobble) instead of chorus.',
        sensibleRange: '30 to 60%.',
      },
    },
  ],
  // Unbound: up to 9 instructions. Depth on a control: +4 (MULTRI/ADDSI/SR/SL/CPY_CC instead of WRDLD), line sized for 20 ms.
  cost: { instructions: 14, coreRegs: 1, delayWords: 962, sineLfos: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes one guitar sound like several playing together, with a gentle shimmer.',
    hearIt: { source: 'guitar-chords', params: { rate: 0.8, depth: 6, mix: 50 } },
    realWorld:
      'Chorus is a signature sound of clean guitar in 1980s pop and new wave, and it is used to thicken ' +
      'clean arpeggios, fretless bass and synth-like pads in many styles.',
    tryThis: [
      'Set Mix to 100% and hear the pure pitch wobble (vibrato), then bring it back to 50%.',
      'Turn Depth to 15 ms and Speed to 3 Hz for a deliberately seasick sound.',
      'Run the chorus after a Drive block and compare it with chorus before the drive.',
    ],
    underTheHood: {
      concept:
        'The block keeps a few milliseconds of your sound in memory and plays a copy back with a delay that ' +
        'slowly grows and shrinks, steered by an LFO. A changing delay bends the pitch slightly up and down. ' +
        'Mixing that wobbly copy with the original makes the shimmering "many players" sound.',
      diagram: 'In -> [short delay, time moved by LFO] -> copy;  Mixer(In, copy) -> Out',
    },
    commonMistakes: [
      'Mix at 100% removes the original, so it sounds like vibrato rather than chorus.',
      'Too much Depth and Speed together makes the sound seasick and out of tune.',
    ],
    related: { blocks: ['mod.tremolo', 'util.mixer', 'control.lfo'], lessons: [] },
  },
  ui: { icon: 'chorus' },
};
