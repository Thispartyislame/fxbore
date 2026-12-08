import type { BlockDef } from '@fxstudio/contracts';
import { codegen, Q_MAX, Q_MIN, SVF_FREQ_MAX, SVF_FREQ_MIN } from './codegen.ts';

export const filterSvf: BlockDef = {
  type: 'filter.svf',
  version: 1,
  category: 'filter',
  title: 'Resonant Filter',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'mode',
      label: 'Type',
      kind: 'enum',
      unit: 'none',
      default: 'lowpass',
      options: [
        { value: 'lowpass', label: 'Low-pass (keeps the lows)' },
        { value: 'bandpass', label: 'Band-pass (keeps a slice)' },
        { value: 'highpass', label: 'High-pass (keeps the highs)' },
        { value: 'notch', label: 'Notch (removes a slice)' },
      ],
      bindable: true,
      docs: {
        what: 'Which part of the sound the filter keeps: the lows, the highs, a slice in the middle, or everything except a slice.',
        low: 'Low-pass: darker and smoother, like a tone knob turned down.',
        mid: 'Band-pass: only a narrow slice around the Cutoff, thin and nasal like an old radio or a wah pedal.',
        high: 'High-pass: thin and bright, the bass is gone. Notch: almost everything stays, one slice vanishes.',
        sensibleRange: 'Low-pass for tone, band-pass for wah sounds, notch for gentle hollow sounds.',
      },
    },
    {
      id: 'freq',
      label: 'Cutoff',
      kind: 'number',
      unit: 'Hz',
      min: SVF_FREQ_MIN,
      max: SVF_FREQ_MAX,
      default: 1000,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'The pitch where the filter does its work: where it starts cutting, or the slice it keeps or removes.',
        low: '100 to 300 Hz: works on the body and boom of the guitar.',
        mid: '500 to 1500 Hz: the middle of the guitar, where a wah does most of its talking.',
        high: '3000 to 6000 Hz: works on the bite and sparkle at the top.',
        sensibleRange: '300 to 3000 Hz. Link it to an Envelope Follower for an auto-wah.',
      },
    },
    {
      id: 'q',
      label: 'Resonance',
      kind: 'number',
      unit: 'none',
      min: Q_MIN,
      max: Q_MAX,
      default: 0.707,
      step: 0.1,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How sharp the filter is around the Cutoff. Higher values make a narrow, ringing peak.',
        low: '0.5 to 0.7: smooth and gentle, no peak at all.',
        mid: '2 to 4: a clear, vocal peak, the sound of a wah pedal.',
        high: '8 to 10: a sharp, whistling peak that rings on its own and can get loud.',
        sensibleRange: '0.7 for plain tone shaping, 2 to 5 for wah and synth sounds.',
      },
    },
  ],
  // Unbound: up to 19 instructions, 6 core registers. Everything on controls: 55 and 12.
  cost: { instructions: 55, coreRegs: 12 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'A filter with four shapes and a Resonance setting that adds a singing peak at the Cutoff.',
    hearIt: { source: 'guitar-riff', params: { mode: 'bandpass', freq: 800, q: 3 } },
    realWorld:
      'This kind of filter is the heart of synthesizers, auto-wah and envelope filter pedals, and talk-box ' +
      'style effects. Band-pass with a moving cutoff is the classic wah sound used in funk and rock.',
    tryThis: [
      'Pick Band-pass, set Resonance to 4 and sweep Cutoff from 300 Hz to 3000 Hz. That is a wah pedal.',
      'Pick Low-pass and raise Resonance from 0.7 to 8. Hear a peak start to whistle at the Cutoff.',
      'Link Cutoff to an Envelope Follower so the filter opens when you pick harder: an auto-wah.',
    ],
    underTheHood: {
      concept:
        'Inside are two smoothing steps in a loop. The first smooths the input, the second smooths that again, ' +
        'and the results are fed back. From the same loop you can tap the low part (after both steps), the band ' +
        'in the middle, the high part (what is left over), or highs plus lows (a notch). Part of the band is ' +
        'fed back to calm the loop; higher Resonance calms it less, which gives a sharper, ringing peak.',
      diagram: 'In - lp - bp/Q -> hp -> (x f, add up) -> bp -> (x f, add up) -> lp;  notch = hp + lp',
    },
    commonMistakes: [
      'In Low-pass and High-pass, high Resonance on a loud signal can clip, because the peak is louder than the input.',
      'In Band-pass mode at low Resonance the slice is wide, so it can sound like nothing much changed.',
    ],
    related: { blocks: ['filter.onepole', 'dyn.envelope'], lessons: ['u2-l3-tone'] },
  },
  ui: { icon: 'filter' },
};
