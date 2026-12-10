import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MIN } from '../shared/lfo.ts';
import { codegen, FL_DEPTH_MAX_MS, FL_DEPTH_MIN_MS, FL_FEEDBACK_MAX, FL_RATE_MAX } from './codegen.ts';

export const modFlanger: BlockDef = {
  type: 'mod.flanger',
  version: 1,
  category: 'modulation',
  title: 'Flanger',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'rate',
      label: 'Speed',
      kind: 'number',
      unit: 'Hz',
      min: RATE_MIN,
      max: FL_RATE_MAX,
      default: 0.25,
      step: 0.05,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How fast the whoosh sweeps up and down.',
        low: 'Under 0.2 Hz: a slow jet-plane sweep that takes several seconds.',
        mid: '0.3 to 1 Hz: a clear, rolling swoosh.',
        high: 'Above 2 Hz: a fast, wobbly warble.',
        sensibleRange:
          '0.1 to 1 Hz. Link it to Tap Tempo and it makes one sweep per tap: tap faster and it speeds up.',
      },
    },
    {
      id: 'depth',
      label: 'Sweep',
      kind: 'number',
      unit: 'ms',
      min: FL_DEPTH_MIN_MS,
      max: FL_DEPTH_MAX_MS,
      default: 3,
      step: 0.1,
      bindable: true,
      docs: {
        what: 'The longest delay the sweep reaches, in milliseconds. A longer sweep moves the whoosh lower.',
        low: '0.5 to 1 ms: the sweep stays high and bright, a thin hiss.',
        mid: '2 to 4 ms: the classic full jet-plane sweep.',
        high: '6 to 8 ms: the sweep dips low and starts to sound like a chorus.',
        sensibleRange: '2 to 5 ms.',
      },
    },
    {
      id: 'feedback',
      label: 'Feedback',
      kind: 'number',
      unit: '%',
      min: -FL_FEEDBACK_MAX,
      max: FL_FEEDBACK_MAX,
      default: 50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of the delayed copy is fed back in. More feedback makes the whoosh ring and whistle.',
        low: 'Negative values: a hollow, boxy sweep with different peaks than positive values, with less bass and a little quieter.',
        mid: '0%: a soft, gentle sweep.',
        high: '70 to 95%: a metallic, ringing, sci-fi whistle. It never gets louder than your playing; the sound between the peaks gets quieter instead.',
        sensibleRange: '30 to 70%, or -30 to -70% for a hollow flavour.',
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
        what: 'How much of the delayed copy you hear next to your original sound.',
        low: 'Under 20%: only a faint sweep.',
        mid: '50%: the deepest whoosh, because the copy and the original cancel each other best.',
        high: '100%: only the moving copy. With Feedback at 0% the whoosh disappears; with Feedback a ringing sweep stays.',
        sensibleRange: '50%. The flanging sound comes from mixing.',
      },
    },
  ],
  // Unbound: up to 13 instructions. Depth on a control: +4, line sized for 8 ms. Feedback on a control: +4 and
  // 1 core register (its level compensation needs |fb|, see FL_FEEDBACK_MAX).
  // ADR-030: +4 instructions and +1 register to round the feedback write toward zero.
  cost: { instructions: 25, coreRegs: 4, delayWords: 386, sineLfos: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Adds a sweeping jet-plane whoosh by mixing your sound with a slightly late, moving copy.',
    hearIt: { source: 'guitar-chords', params: { rate: 0.25, depth: 3, feedback: 60, mix: 50 } },
    realWorld:
      'Flanging started in recording studios, where two tape machines playing the same song drifted apart by ' +
      'a few milliseconds. As a pedal it is used for the jet-plane sweep in classic and hard rock, on ' +
      'drums and bass in funk, and with high feedback for sci-fi sounds.',
    tryThis: [
      'Set Speed to 0.2 Hz, Feedback to 70% and strum a chord. Hear the jet-plane sweep.',
      'Flip Feedback from 60% to -60% and compare: same sweep, a more hollow colour.',
      'Set Feedback to 0% and Mix to 100%: the whoosh disappears and only a slight pitch wobble is left.',
    ],
    underTheHood: {
      concept:
        'Mixing a sound with a copy that is a few milliseconds late cancels some pitches and boosts others, ' +
        'like the teeth of a comb (a comb filter). An LFO slowly changes the delay, so the teeth slide up and ' +
        'down and you hear a sweep. Feeding some of the copy back in sharpens the teeth into ringing peaks. ' +
        'The flanger turns its input down as Feedback goes up, so the tallest peak is never louder than what ' +
        'you play.',
      diagram: 'In + Feedback -> [delay line, read point moved by LFO] -> copy;  Mixer(In, copy) -> Out',
    },
    commonMistakes: [
      'Mix at 0% removes the effect, and at 100% with no Feedback the whoosh vanishes too: it comes from mixing.',
      'Expecting more Feedback to make it louder. It makes the sweep sharper and more ringing, not louder: the ' +
        'peaks stay at your playing level and the rest gets quieter. Negative Feedback also thins out the bass, ' +
        'most of all with Mix at 100%.',
    ],
    related: { blocks: ['mod.chorus', 'mod.phaser', 'util.mixer'], lessons: [] },
  },
  ui: { icon: 'chorus' },
};
