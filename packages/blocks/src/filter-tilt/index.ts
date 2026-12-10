import type { BlockDef } from '@fxstudio/contracts';
import { codegen, TILT_FREQ_MAX, TILT_FREQ_MIN } from './codegen.ts';

export const filterTilt: BlockDef = {
  type: 'filter.tilt',
  version: 1,
  category: 'filter',
  title: 'Tilt EQ',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'tilt',
      label: 'Tilt',
      kind: 'number',
      unit: '%',
      min: -100,
      max: 100,
      default: 0,
      step: 1,
      bindable: true,
      docs: {
        what: 'Tips the sound darker or brighter with one control: highs go up while lows go down, or the other way round.',
        low: '-100%: lows up 6 dB and highs down 6 dB, a dark, warm sound.',
        mid: '0%: flat, the sound passes unchanged.',
        high: '+100%: highs up 6 dB and lows down 6 dB, a bright, thin sound.',
        sensibleRange: '-50% to +50%. Small moves already make a clear difference.',
      },
    },
    {
      id: 'freq',
      label: 'Pivot',
      kind: 'number',
      unit: 'Hz',
      min: TILT_FREQ_MIN,
      max: TILT_FREQ_MAX,
      default: 800,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'The pitch the see-saw balances on: sounds well below it move one way, sounds well above it the other, and sounds at the Pivot stay as loud as they were.',
        low: '200 to 400 Hz: most of the guitar counts as "high", so tilting mostly changes the bass.',
        mid: '600 to 1200 Hz: the middle of the guitar, a balanced tone control.',
        high: '2000 to 4000 Hz: only the top counts as "high", so tilting mostly changes the sparkle.',
        sensibleRange:
          '500 to 1500 Hz for a general tone control. On a pot the chip works the filter out from a close fit (within about 1% of the shown frequency).',
      },
    },
  ],
  // Tilt and Pivot on controls: 33 instructions and 7 core registers (ADR-030: the bilinear split at Pivot x 2^t,
  // +7 and +2).
  cost: { instructions: 33, coreRegs: 7 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'One setting that makes the sound darker one way and brighter the other, like a see-saw.',
    hearIt: { source: 'guitar-chords', params: { tilt: 70, freq: 800 } },
    realWorld:
      'Tilt controls appear on studio EQs, bass amps and some overdrive pedals as a single "tone" knob. They ' +
      'are popular because one knob changes the whole character without making the sound louder overall.',
    tryThis: [
      'Play the chords and move Tilt from -100% to +100%. Hear the sound go from warm and dull to thin and bright.',
      "Link Tilt to a pot and set the pot's range so the middle is flat: you have built a one-pot tone control.",
      'Put a Tilt EQ before a Drive. Tilting bright makes the drive sound crisp; tilting dark makes it smooth.',
    ],
    underTheHood: {
      concept:
        'A smoothing filter splits the sound into lows and highs. The highs are multiplied by 2 ' +
        'to the power of the tilt and the lows by 2 to the power of minus the tilt, so at full tilt one side ' +
        'doubles (+6 dB) while the other halves (-6 dB). The split point slides up or down a little with the ' +
        'tilt, so the Pivot itself always stays at the same loudness. When a pot or LFO moves Tilt, the chip works those powers ' +
        'out every sample with its built-in power-of-two instruction.',
      diagram: 'In -> [smooth] -> lows x 2^-t;  In - lows = highs x 2^t;  Out = sum',
    },
    commonMistakes: [
      'Expecting a big change in loudness: a tilt mostly changes the colour, because one side goes up while the other goes down.',
      'Leaving the Pivot far from your instrument: with a 4000 Hz pivot, tilting barely touches a bass guitar.',
    ],
    related: { blocks: ['filter.shelf', 'filter.onepole'], lessons: ['u2-l3-tone'] },
  },
  ui: { icon: 'filter' },
};
