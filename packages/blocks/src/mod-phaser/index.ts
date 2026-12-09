import type { BlockDef } from '@fxstudio/contracts';
import { RATE_MIN } from '../shared/lfo.ts';
import { codegen, PH_FEEDBACK_MAX, PH_RATE_MAX } from './codegen.ts';

export const modPhaser: BlockDef = {
  type: 'mod.phaser',
  version: 1,
  category: 'modulation',
  title: 'Phaser',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'rate',
      label: 'Speed',
      kind: 'number',
      unit: 'Hz',
      min: RATE_MIN,
      max: PH_RATE_MAX,
      default: 0.5,
      step: 0.05,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How fast the swirl moves up and down.',
        low: 'Under 0.3 Hz: a slow, dreamy sweep.',
        mid: '0.5 to 1 Hz: the classic swirling phaser.',
        high: 'Above 2 Hz: a fast, bubbly wobble.',
        sensibleRange:
          '0.2 to 1.5 Hz. Speed range "Fast" makes every setting four times faster. Link it to Tap Tempo and it makes one sweep per tap: tap faster and it speeds up.',
      },
    },
    {
      id: 'depth',
      label: 'Depth',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 100,
      step: 1,
      bindable: true,
      docs: {
        what: 'How far the swirl travels. At 100% it sweeps from about 150 Hz to 2500 Hz.',
        low: '0%: the notches stand still, a fixed hollow colour with no movement.',
        mid: '50%: a gentler sweep around the middle of the range.',
        high: '100%: the full sweep from low to high.',
        sensibleRange: '60 to 100%.',
      },
    },
    {
      id: 'feedback',
      label: 'Feedback',
      kind: 'number',
      unit: '%',
      min: 0,
      max: PH_FEEDBACK_MAX,
      default: 30,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of the shifted sound is fed back in, which makes the swirl sharper and more vocal.',
        low: '0%: smooth and soft.',
        mid: '30 to 50%: a clearer, more talking sweep.',
        high: '70 to 80%: a sharp, ringing, almost whistling sweep. It never gets louder than your playing: the phaser turns its input down as you add Feedback, so the ringing peaks stay at your normal level.',
        sensibleRange: '0 to 50% for most playing.',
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
        what: 'How much of the shifted sound you hear next to your original sound.',
        low: 'Under 20%: only a faint swirl.',
        mid: '50%: the deepest swirl, because the two sounds cancel each other best.',
        high: '100%: only the shifted sound. With Feedback at 0% it sounds almost dry.',
        sensibleRange: '50%. The phasing sound comes from mixing.',
      },
    },
    {
      id: 'stages',
      label: 'Stages',
      kind: 'enum',
      unit: 'none',
      default: '4',
      options: [
        { value: '2', label: '2 stages (one notch, subtle)' },
        { value: '4', label: '4 stages (two notches, classic)' },
        { value: '6', label: '6 stages (three notches, rich)' },
        { value: '8', label: '8 stages (four notches, deep)' },
      ],
      bindable: true,
      docs: {
        what: 'How many phase-shift steps the sound goes through. Every two stages add one notch to the sweep.',
        low: '2 stages: one notch, a soft and subtle swirl.',
        mid: '4 stages: two notches, the classic phaser sound.',
        high: '6 or 8 stages: three or four notches, a thicker, deeper and more complex swirl. Uses more of the chip.',
        sensibleRange:
          '4 stages for the classic sound. On a pot, the quarters of its turn pick 2, 4, 6 and 8; on a switch, off and on pick two of them (for example 4 and 8). Then all eight stages run, which costs more of the chip.',
      },
    },
    {
      id: 'range',
      label: 'Speed range',
      kind: 'enum',
      unit: 'none',
      default: 'normal',
      options: [
        { value: 'normal', label: 'Normal (x1)' },
        { value: 'fast', label: 'Fast (x4)' },
      ],
      bindable: true,
      docs: {
        what: 'Like the slow/fast switch on many phasers: Fast makes the swirl four times quicker than the Speed setting, so one flick jumps between a slow sweep and a fast, bubbly one.',
        low: 'Normal: the swirl moves at the Speed you set.',
        mid: 'Put it on a switch to jump between your slow speed and four times that speed while you play.',
        high: 'Fast: four times the Speed, up to 20 Hz (Speed 5 Hz). 0.5 Hz becomes 2 Hz.',
        sensibleRange: 'Normal for slow swirls; Fast for a quick, warbling sound. Best on a switch.',
      },
    },
  ],
  // Unbound: up to 31 instructions (8 stages), 4 core registers. Stages on a control: all 8 stages run.
  // Worst case: everything on controls (73 instructions), or Speed range on a control with a fixed Speed (+3
  // registers for its two preset LFO values and the zone). See BINDABILITY.md.
  cost: { instructions: 73, coreRegs: 13, mregs: 8, sineLfos: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes a smooth, swirling whoosh by moving a few cut-out notches up and down the sound.',
    hearIt: { source: 'guitar-chords', params: { rate: 0.5, depth: 100, feedback: 30, mix: 50 } },
    realWorld:
      'Phasers are a staple of 1970s rock and funk guitar, electric piano and synth pads. A slow phaser adds ' +
      'movement to clean chords and leads, and a fast one gives a bubbly, rotating-speaker-like feel.',
    tryThis: [
      'Set Speed to 0.3 Hz and play a chord. Hear the slow swirl move through it.',
      'Compare 2, 4, 6 and 8 Stages with Feedback at 50%. Each step adds one more notch.',
      'Put Speed range on a switch and Speed at 0.5 Hz. Flick it: the slow swirl jumps to a fast 2 Hz warble.',
    ],
    underTheHood: {
      concept:
        'An all-pass filter lets every pitch through at the same loudness but delays some pitches more than ' +
        'others (it shifts their phase). After a few of these in a row, some pitches come out exactly opposite ' +
        'to the original. Mixing with the original cancels those pitches, making notches. An LFO changes the ' +
        'filters so the notches slide up and down. Unlike a flanger, the notches are few and spread unevenly. ' +
        'Every two stages add one notch, so 8 stages give four. Feedback sends some of the shifted sound back ' +
        'into the filters, which turns the gaps between the notches into ringing peaks; the phaser turns its ' +
        'input down by the same amount, so the tallest peak is never louder than what you play. Speed range ' +
        '"Fast" runs the LFO four times faster than the Speed setting.',
      diagram:
        'In (+ Feedback) -> [all-pass] x 2, 4, 6 or 8 -> shifted;  Mixer(In, shifted) -> Out;  LFO (Speed x range) moves the all-passes',
    },
    commonMistakes: [
      'Mix at 0% or 100% (with no Feedback) removes the swirl: it only exists when both sounds are mixed.',
      'Expecting more Feedback to make it louder. It makes the sweep sharper, not louder: the peaks stay at your playing level and the rest of the sound gets a little quieter. Use a Gain block after the phaser if you want it louder.',
      'Speed range on Fast with Speed already high: the sweep turns into a fast warble or buzz. Lower Speed.',
    ],
    related: { blocks: ['mod.flanger', 'mod.chorus', 'util.mixer'], lessons: [] },
  },
  ui: { icon: 'chorus' },
};
