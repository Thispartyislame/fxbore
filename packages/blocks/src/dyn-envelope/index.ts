import type { BlockDef } from '@fxstudio/contracts';
import { ATTACK_MAX_MS, ATTACK_MIN_MS, codegen, RELEASE_MAX_MS, RELEASE_MIN_MS } from './codegen.ts';

export const dynEnvelope: BlockDef = {
  type: 'dyn.envelope',
  version: 1,
  category: 'dynamics',
  title: 'Envelope Follower',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'control' }],
  params: [
    {
      id: 'attack',
      label: 'Attack',
      kind: 'number',
      unit: 'ms',
      min: ATTACK_MIN_MS,
      max: ATTACK_MAX_MS,
      default: 5,
      step: 0.5,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How quickly the output rises when you play louder. It gets about two thirds of the way there in this time.',
        low: '0.5 to 2 ms: jumps up instantly with every pick attack.',
        mid: '5 to 20 ms: follows notes closely but smooths out the very start.',
        high: '100 to 200 ms: swells up slowly, even when you pick hard.',
        sensibleRange: '2 to 20 ms.',
      },
    },
    {
      id: 'release',
      label: 'Release',
      kind: 'number',
      unit: 'ms',
      min: RELEASE_MIN_MS,
      max: RELEASE_MAX_MS,
      default: 150,
      step: 1,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How slowly the output falls when the sound gets quieter. It falls about two thirds of the way in this time.',
        low: '10 to 50 ms: drops quickly and can wobble along with low notes.',
        mid: '100 to 300 ms: falls smoothly as a note dies away.',
        high: '1000 ms and up: stays up for a long time after you stop.',
        sensibleRange: '100 to 500 ms.',
      },
    },
    {
      id: 'gain',
      label: 'Sensitivity',
      kind: 'number',
      unit: 'dB',
      min: 0,
      max: 30,
      default: 12,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'Turns the output up, so normal playing reaches a useful amount. The output never goes above full (1).',
        low: '0 dB: only very loud playing gets anywhere near full.',
        mid: '12 dB: normal picking reaches about the middle to the top.',
        high: '24 to 30 dB: even soft playing pushes the output to full.',
        sensibleRange: '6 to 18 dB. Turn it up until hard picking just reaches the top.',
      },
    },
  ],
  // Unbound: 12 instructions, 5 core registers. All on controls: 27; +1 MREG when only Attack is.
  cost: { instructions: 27, coreRegs: 5, mregs: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Turns how loud you play into a control signal, so your picking can move other settings.',
    hearIt: { source: 'guitar-riff', params: { attack: 5, release: 150, gain: 12 } },
    realWorld:
      'Envelope followers drive auto-wah and envelope filter pedals, the "touch wah" sound of funk guitar and ' +
      'bass. They also sit inside compressors, noise gates and swell effects, anywhere a pedal needs to know ' +
      'how loud you are playing.',
    tryThis: [
      'Link the output to a Resonant Filter Cutoff (Band-pass, Resonance 3). Pick soft, then hard: an auto-wah.',
      'Link the output to a Tremolo Depth so the pulsing only appears when you play hard.',
      'Raise Release to 1000 ms and hear the effect it controls hang on after each note.',
    ],
    underTheHood: {
      concept:
        'Sound swings above and below zero many times a second, so first the block takes its size (it flips ' +
        'the negative half up). Then it smooths that with a fast step when the size grows (Attack) and a slow ' +
        'step when it shrinks (Release). The result is a slow line that follows how loud you play, from 0 for ' +
        'silence up to 1.',
      diagram: 'In -> [size, flip negatives] -> [rise by Attack, fall by Release] -> (x Sensitivity) -> Out',
    },
    commonMistakes: [
      'Sensitivity too low: the control barely moves, so the effect it drives seems stuck.',
      'Release too short: the output wobbles with every cycle of a low note and makes a buzzy sound.',
    ],
    related: { blocks: ['filter.svf', 'mod.tremolo', 'control.lfo'], lessons: [] },
  },
  ui: { icon: 'envelope' },
};
