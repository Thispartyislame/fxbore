import type { BlockDef } from '@fxstudio/contracts';
import {
  codegen,
  COMP_ATTACK_MAX,
  COMP_ATTACK_MIN,
  COMP_MAKEUP_MAX,
  COMP_RATIO_MAX,
  COMP_RATIO_MIN,
  COMP_RELEASE_MAX,
  COMP_RELEASE_MIN,
  COMP_THRESHOLD_MAX,
  COMP_THRESHOLD_MIN,
} from './codegen.ts';

export const dynCompressor: BlockDef = {
  type: 'dyn.compressor',
  version: 1,
  category: 'dynamics',
  title: 'Compressor',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'threshold',
      label: 'Threshold',
      kind: 'number',
      unit: 'dB',
      min: COMP_THRESHOLD_MIN,
      max: COMP_THRESHOLD_MAX,
      default: -20,
      step: 1,
      bindable: true,
      docs: {
        what: 'The loudness where squeezing starts. Sounds quieter than this pass unchanged; louder ones get turned down.',
        low: '-50 to -35 dB: almost everything is squeezed, a very even, flat sound.',
        mid: '-25 to -15 dB: loud picking is tamed, soft playing is left alone.',
        high: '-10 to 0 dB: only the very loudest peaks are touched.',
        sensibleRange: '-30 to -10 dB.',
      },
    },
    {
      id: 'ratio',
      label: 'Ratio',
      kind: 'number',
      unit: 'ratio',
      min: COMP_RATIO_MIN,
      max: COMP_RATIO_MAX,
      default: 4,
      step: 0.5,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How hard the squeezing is: at 4, every 4 dB of extra loudness above the Threshold comes out as only 1 dB.',
        low: '1.5 to 2: gentle, you barely notice it working.',
        mid: '4 to 6: clearly even, the classic "squashed" clean guitar sound.',
        high: '10 to 20: almost a wall; nothing gets much louder than the Threshold.',
        sensibleRange: '2 to 8 for most playing.',
      },
    },
    {
      id: 'attack',
      label: 'Attack',
      kind: 'number',
      unit: 'ms',
      min: COMP_ATTACK_MIN,
      max: COMP_ATTACK_MAX,
      default: 5,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How quickly the compressor reacts when the sound gets loud.',
        low: '0.5 to 2 ms: grabs the very start of each note, which can sound dull.',
        mid: '5 to 20 ms: lets the "click" of the pick through, then squeezes.',
        high: '50 to 100 ms: a slow squeeze; the start of each note stays punchy and loud.',
        sensibleRange: '3 to 30 ms.',
      },
    },
    {
      id: 'release',
      label: 'Release',
      kind: 'number',
      unit: 'ms',
      min: COMP_RELEASE_MIN,
      max: COMP_RELEASE_MAX,
      default: 150,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'How quickly the compressor lets go after the sound gets quieter again.',
        low: '10 to 50 ms: lets go fast; can make the volume flutter on low notes.',
        mid: '100 to 300 ms: smooth and natural for most playing.',
        high: '1000 to 2000 ms: stays squeezed for a long time, a slow "breathing" swell back.',
        sensibleRange: '80 to 400 ms.',
      },
    },
    {
      id: 'makeup',
      label: 'Makeup',
      kind: 'number',
      unit: 'dB',
      min: 0,
      max: COMP_MAKEUP_MAX,
      default: 6,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'Turns the whole sound back up after squeezing, so it is as loud as before or louder.',
        low: '0 dB: no extra volume; the compressed sound is quieter than the original.',
        mid: '6 to 12 dB: about as loud as before, with soft notes now louder than they were.',
        high: '18 to 24 dB: very loud; quiet hiss is turned up too, and peaks can clip.',
        sensibleRange: '3 to 12 dB.',
      },
    },
  ],
  // Unbound: 25 instructions, 7 core registers. Everything on controls: 45 and 9 (+1 MREG when only Attack is).
  cost: { instructions: 45, coreRegs: 9, mregs: 1 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Evens out your playing: loud notes are turned down, so soft and loud sound more alike.',
    hearIt: {
      source: 'guitar-riff',
      params: { threshold: -24, ratio: 6, attack: 5, release: 150, makeup: 9 },
    },
    realWorld:
      'Compressors are on almost every recording and many pedalboards. Country and funk players use them for a ' +
      'smooth, snappy clean sound with long sustain; bass players use them to keep every note at the same level.',
    tryThis: [
      'Put Ratio on a pot with the Threshold at -24 dB and sweep it from 1 to 8 while you play. Hear the loud ' +
        'starts of the notes get tamed.',
      'Set Attack to 0.5 ms and then 50 ms. Hear the pick click disappear, then come back.',
      'Raise Makeup until the compressed riff is as loud as the bypassed one, then compare: the notes ring longer.',
    ],
    underTheHood: {
      concept:
        'The compressor measures how loud the sound is, using Attack and Release to decide how fast the ' +
        'measurement can rise and fall. It works in "doublings" with the chip\'s log and power-of-two ' +
        'instructions: for every doubling of loudness above the Threshold it takes away a share set by the Ratio, ' +
        'turns that into a volume, multiplies the sound by it and then adds the Makeup gain. Every setting can ' +
        'follow a pot: the chip then works out the Ratio, Attack, Release and Makeup from the pot many thousand ' +
        'times a second, using the same log and power-of-two instructions, so the numbers stay true to within ' +
        'about 0.1% (Makeup within 0.01 dB).',
      diagram:
        'In -> [how loud?] -> how far over Threshold? -> x (1 - 1/Ratio) -> volume -> x In -> x makeup -> Out',
    },
    commonMistakes: [
      'Too much Makeup: the quiet parts, including hiss and hum, become loud too.',
      'A very fast Release on low notes: the volume follows each wave and the sound flutters or buzzes.',
    ],
    related: { blocks: ['dyn.gate', 'dyn.envelope', 'util.gain'], lessons: [] },
  },
  ui: { icon: 'envelope' },
};
