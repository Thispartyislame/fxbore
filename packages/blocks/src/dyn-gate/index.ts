import type { BlockDef } from '@fxstudio/contracts';
import {
  codegen,
  GATE_RELEASE_MAX,
  GATE_RELEASE_MIN,
  GATE_THRESHOLD_MAX,
  GATE_THRESHOLD_MIN,
} from './codegen.ts';

export const dynGate: BlockDef = {
  type: 'dyn.gate',
  version: 1,
  category: 'dynamics',
  title: 'Noise Gate',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'threshold',
      label: 'Threshold',
      kind: 'number',
      unit: 'dB',
      min: GATE_THRESHOLD_MIN,
      max: GATE_THRESHOLD_MAX,
      default: -50,
      step: 1,
      bindable: true,
      docs: {
        what: 'How loud the sound must be for the gate to open. Anything quieter is switched off.',
        low: '-80 to -60 dB: only the faintest hiss is removed.',
        mid: '-50 to -40 dB: hum and hiss between notes go away, your playing stays.',
        high: '-25 to -10 dB: only loud playing gets through; soft notes and fading tails are cut off.',
        sensibleRange: '-60 to -35 dB. Raise it until the noise stops, then back off a little.',
      },
    },
    {
      id: 'release',
      label: 'Release',
      kind: 'number',
      unit: 'ms',
      min: GATE_RELEASE_MIN,
      max: GATE_RELEASE_MAX,
      default: 150,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How quickly the sound fades out once it drops below the Threshold.',
        low: '5 to 30 ms: snaps shut, very tight, can sound choppy.',
        mid: '100 to 300 ms: a natural fade, like the note ending by itself.',
        high: '1000 to 2000 ms: a slow fade that keeps the tails of notes.',
        sensibleRange: '50 to 300 ms.',
      },
    },
  ],
  // Unbound: 20 instructions, 7 core registers. Release on a control: 25 (and one register fewer).
  cost: { instructions: 25, coreRegs: 7 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Switches the sound off when you stop playing, so hiss and hum disappear between notes.',
    hearIt: { source: 'guitar-note', params: { threshold: -30, release: 60 } },
    realWorld:
      'Noise gates sit on most high-gain and metal pedalboards to silence the hiss of distortion between riffs. ' +
      'Set very tight they give the chopped, stop-start rhythm sound of modern metal.',
    tryThis: [
      'Play the single note with Threshold at -30 dB. Hear the end of the note get cut off as it fades.',
      'Set Release to 20 ms and then 1000 ms. Hear the gate snap shut or fade out gently.',
      'Set Threshold to -15 dB and play the riff: only the loudest start of each note gets through, a choppy stutter.',
    ],
    underTheHood: {
      concept:
        'The gate keeps a smoothed measure of how loud the sound is (over about 10 ms). While it is above the ' +
        'Threshold the gate is fully open and the sound passes unchanged. When it drops below, the gate does ' +
        'not slam shut: its volume shrinks a little every sample, reaching about a third after the Release time.',
      diagram: 'In -> [how loud?] -> above Threshold? -> open now / fade out -> x In -> Out',
    },
    commonMistakes: [
      'Threshold too high: soft notes and the natural fade of each note are chopped off.',
      'Putting the gate after a delay or reverb: it cuts off the echoes. Put it before them.',
    ],
    related: { blocks: ['dyn.compressor', 'dyn.envelope', 'dyn.drive'], lessons: [] },
  },
  ui: { icon: 'envelope' },
};
