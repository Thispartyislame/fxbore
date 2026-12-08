import type { BlockDef } from '@fxstudio/contracts';
import { codegen, HARDCLIP_DRIVE_MAX } from './codegen.ts';

export const dynHardclip: BlockDef = {
  type: 'dyn.hardclip',
  version: 1,
  category: 'dynamics',
  title: 'Hard Clip',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'drive',
      label: 'Drive',
      kind: 'number',
      unit: 'dB',
      min: 0,
      max: HARDCLIP_DRIVE_MAX,
      default: 18,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'How hard the sound is pushed into the ceiling. Everything that would go past the ceiling is cut off flat.',
        low: '0 to 6 dB: only the loudest peaks are cut, a slight edge.',
        mid: '12 to 24 dB: a buzzy, aggressive distortion.',
        high: '30 to 40 dB: almost every part of the wave is flattened, a square, fuzzy sound.',
        sensibleRange: '12 to 30 dB.',
      },
    },
    {
      id: 'level',
      label: 'Level',
      kind: 'number',
      unit: 'dB',
      min: -36,
      max: 0,
      default: -9,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'The volume after clipping. Clipped sound is as loud as it can be, so you usually turn it down here.',
        low: '-24 dB and below: much quieter than the clean sound.',
        mid: '-12 to -6 dB: about as loud as a clean guitar.',
        high: '0 dB: full volume, very loud compared with a clean sound.',
        sensibleRange: '-15 to -6 dB.',
      },
    },
  ],
  // Unbound: 4 instructions. Drive on a control: 7 (EXP2 gain).
  cost: { instructions: 7, coreRegs: 1 },
  codegen,
  docs: {
    oneLiner: 'A harsh, buzzy distortion: the tops of the sound wave are chopped off flat.',
    hearIt: { source: 'guitar-riff', params: { drive: 24, level: -12 } },
    realWorld:
      'Hard clipping is the raw sound of fuzz and of an overloaded mixing desk or digital recorder. Fuzz pedals ' +
      'in garage rock, punk and stoner rock lean on it, and many distortions mix it with softer clipping.',
    tryThis: [
      'Set Drive to 6 dB, then 30 dB, on the riff. Hear the sound go from a slight edge to a buzzing square wave.',
      'Compare it with the Drive block at the same settings: the Drive rounds the peaks off, this one cuts them flat.',
      'Put a Tone Filter (low-pass at 2000 Hz) after it to take the sharp fizz off the top.',
    ],
    underTheHood: {
      concept:
        'The sound is multiplied by the Drive amount. The chip cannot hold a number bigger than full scale, and ' +
        'the multiply instruction it uses here stops at the biggest number instead of wrapping round, so every ' +
        'peak that goes past full scale is held flat at the ceiling. Flat tops add many harsh overtones.',
      diagram: 'In -> x drive -> [stop at +/- full scale] -> x level -> Out',
    },
    commonMistakes: [
      'Leaving Level at 0 dB: the clipped sound is far louder than the clean one and can hurt your ears.',
      'Using lots of drive on chords: the notes mix into a harsh noise. Hard clipping suits single notes and power chords.',
    ],
    related: {
      blocks: ['dyn.drive', 'dyn.asym', 'filter.onepole'],
      lessons: ['u1-l3-clipping', 'u2-l4-boost-drive'],
    },
  },
  ui: { icon: 'drive' },
};
