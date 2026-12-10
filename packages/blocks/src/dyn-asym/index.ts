import type { BlockDef } from '@fxstudio/contracts';
import { ASYM_BIAS_MAX, ASYM_DRIVE_MAX, codegen } from './codegen.ts';

export const dynAsym: BlockDef = {
  type: 'dyn.asym',
  version: 1,
  category: 'dynamics',
  title: 'Asymmetric Drive',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'drive',
      label: 'Drive',
      kind: 'number',
      unit: 'dB',
      min: 0,
      max: ASYM_DRIVE_MAX,
      default: 12,
      step: 0.5,
      bindable: true,
      docs: {
        what: 'How hard the sound is pushed into the clipper. More drive means more distortion.',
        low: '0 to 6 dB: mostly clean, with a little warmth on loud notes.',
        mid: '12 to 18 dB: a crunchy, warm overdrive.',
        high: '24 to 30 dB: heavy distortion with long sustain.',
        sensibleRange: '6 to 24 dB.',
      },
    },
    {
      id: 'bias',
      label: 'Asymmetry',
      kind: 'number',
      unit: '%',
      min: 0,
      max: ASYM_BIAS_MAX,
      default: 25,
      step: 1,
      bindable: true,
      docs: {
        what: 'How lopsided the clipping is: how much sooner the top of the wave hits the ceiling than the bottom.',
        low: '0%: both halves clip the same, like the plain Drive block.',
        mid: '20 to 30%: a warm, slightly "singing" sound with an added tone an octave up.',
        high: '40 to 50%: very lopsided: the top of the wave is squashed hard while the bottom stays round.',
        sensibleRange: '10 to 35%.',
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
        mid: '-12 to -6 dB: about as loud as a clean guitar for most settings.',
        high: '0 dB: full volume; loud settings can clip a little more at the very end.',
        sensibleRange: '-12 to -3 dB.',
      },
    },
  ],
  // Unbound: 18 instructions, 4 core registers. Drive and Bias on controls: 36 and 6 (ADR-030: +10 and +1 so a
  // bias on a control keeps Drive + Level exact).
  cost: { instructions: 36, coreRegs: 6 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'A warm overdrive that clips the top and bottom of the sound differently.',
    hearIt: { source: 'guitar-riff', params: { drive: 18, bias: 30, level: -6 } },
    realWorld:
      'Lopsided clipping is the sound of a single overdriven tube or transistor stage. It is behind many warm, ' +
      'touch-sensitive overdrives and vintage-style fuzzes used in blues, classic rock and indie music.',
    tryThis: [
      'Set Drive to 18 dB and move Asymmetry from 0% to 40%. Hear the sound go from even and buzzy to warmer and rounder.',
      'Play the bass note with Asymmetry at 0%, then at 40%. With asymmetry a higher tone, an octave up, joins the note.',
      'Compare it with the Hard Clip block: this one is smoother and warmer, the Hard Clip buzzier.',
    ],
    underTheHood: {
      concept:
        'Before the sound reaches a soft clipper (the same curve the Drive block uses), a fixed amount is ' +
        'added to it, so the wave sits higher up. Its top reaches the ceiling sooner than its bottom, and the ' +
        'wave comes out lopsided. A lopsided wave contains tones an octave above the note, which ears hear as ' +
        'warm. The shift also adds a steady offset, which a built-in DC blocker (10 Hz) removes again.',
      diagram: 'In -> x drive -> + asymmetry -> [soft clip] -> [DC blocker] -> x level -> Out',
    },
    commonMistakes: [
      'Leaving Level at 0 dB with lots of Asymmetry: the bottom half of the wave then reaches full scale and clips hard at the very end.',
      'Turning Asymmetry up with Drive at 0 dB: only loud notes reach the clipper, so you hear little difference.',
    ],
    related: { blocks: ['dyn.drive', 'dyn.hardclip', 'filter.dcblock'], lessons: ['u2-l4-boost-drive'] },
  },
  ui: { icon: 'drive' },
};
