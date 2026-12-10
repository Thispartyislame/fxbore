import type { BlockDef } from '@fxstudio/contracts';
import { codegen, DRIVE_MAX_DB } from './codegen.ts';

export const dynDrive: BlockDef = {
  type: 'dyn.drive',
  version: 1,
  category: 'dynamics',
  title: 'Drive',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'drive',
      label: 'Drive',
      kind: 'number',
      unit: 'dB',
      min: 0,
      max: DRIVE_MAX_DB,
      default: 12,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'How hard the sound is pushed into the clipper. More drive means more distortion.',
        low: '0 to 6 dB: clean to slightly warm, only the loudest notes get rounded off.',
        mid: '12 to 18 dB: a crunchy overdrive.',
        high: 'Above 24 dB: thick, compressed distortion with lots of sustain.',
        sensibleRange: '6 to 24 dB.',
      },
    },
    {
      id: 'level',
      label: 'Level',
      kind: 'number',
      unit: 'dB',
      min: -36,
      max: 0,
      default: -6,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'The volume after the distortion, so you can match it with the clean sound. A quiet note gets louder by exactly Drive plus Level; loud notes are squashed.',
        low: '-24 dB and below: much quieter than the clean sound.',
        mid: '-12 to -6 dB: about as loud as a clean guitar for most drive settings.',
        high: '0 dB: full volume; the clipped sound is already as loud as it can be.',
        sensibleRange: '-12 to -3 dB.',
      },
    },
  ],
  // Unbound: 10 instructions. Drive on a control: 13 (EXP2 gain).
  cost: { instructions: 13, coreRegs: 2 },
  codegen,
  docs: {
    oneLiner: 'Adds warm, crunchy distortion by squashing the loudest parts of the sound.',
    hearIt: { source: 'guitar-riff', params: { drive: 18, level: -6 } },
    realWorld:
      'Overdrive and distortion pedals are the most common pedals of all. Light drive is used in blues and ' +
      'country, medium drive in classic rock, and heavy drive in hard rock and metal.',
    tryThis: [
      'Sweep Drive from 0 dB to 30 dB and hear clean turn into crunch and then into heavy distortion.',
      'Put a Tone Filter (low-pass, about 3000 Hz) after the Drive to smooth away fizz.',
      'Compare chords and single notes at high Drive: chords get messy faster.',
    ],
    underTheHood: {
      concept:
        'The block first turns the sound up a lot, then passes it through a curve that bends smoothly near the ' +
        'top and bottom instead of chopping. Loud parts get rounded off, which adds new harmonics: the warm ' +
        'buzz we call overdrive. Gentle rounding is "soft clipping"; a hard chop would be "hard clipping".',
      diagram: 'In -> (x drive) -> [S-shaped curve] -> (x level) -> Out',
    },
    commonMistakes: [
      'Leaving Level at 0 dB: the drive sound jumps much louder than the clean sound.',
      'Too much Drive makes chords mushy. Use less drive, or a Tone Filter, for chords.',
    ],
    related: { blocks: ['filter.onepole', 'util.gain'], lessons: ['u2-l4-boost-drive'] },
  },
  ui: { icon: 'drive' },
};
