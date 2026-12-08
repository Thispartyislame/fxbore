import type { BlockDef, ParamDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

/** An EQ band setting: -100% (cut 15 dB) to +100% (boost 15 dB), 0% flat. */
function band(id: string, label: string, def: number, docs: ParamDef['docs']): ParamDef {
  return {
    id,
    label,
    kind: 'number',
    unit: '%',
    min: -100,
    max: 100,
    default: def,
    step: 1,
    bindable: true,
    docs,
  };
}

export const dynChainsaw: BlockDef = {
  type: 'dyn.chainsaw',
  version: 1,
  category: 'dynamics',
  title: 'Chainsaw Distortion',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'drive',
      label: 'Drive',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 80,
      step: 1,
      bindable: true,
      docs: {
        what:
          'How hard the guitar is pushed into the two clippers. 0% adds nothing before them, 100% adds 27 dB ' +
          'before each one (54 dB in total).',
        low: '0 to 20%: a gritty, broken-up crunch; single notes still sound clean-ish when played softly.',
        mid: '40 to 60%: full distortion with a lot of sustain.',
        high: '80 to 100%: a solid wall of buzz; every note sustains and quiet playing sounds as loud as hard playing.',
        sensibleRange: '60 to 100% for the chainsaw sound, 20 to 40% for heavy rhythm crunch.',
      },
    },
    band('low', 'Low', 100, {
      what:
        'Turns the deep bass (around 100 Hz) up or down after the distortion. +100% is a 15 dB boost, -100% a ' +
        '15 dB cut, 0% leaves it alone.',
      low: '-100 to -50%: thin and small, like a radio.',
      mid: '0%: the plain distortion, neither boomy nor thin.',
      high: '+50 to +100%: a huge, rumbling low end. All the way up is half of the signature chainsaw sound.',
      sensibleRange: '+50 to +100% for the chainsaw sound; less if your speakers or amp start to boom.',
    }),
    band('mid', 'Mid', 0, {
      what: 'Turns the middle of the sound (around 650 Hz) up or down. +100% is a 15 dB boost, -100% a 15 dB cut.',
      low: '-100 to -50%: a hollow, scooped sound that can disappear behind drums.',
      mid: '0%: neutral.',
      high: '+50 to +100%: a thick, honking sound that pushes through a band mix.',
      sensibleRange: '-30 to +50%.',
    }),
    band('high', 'High', 100, {
      what:
        'Turns the upper middle (around 1600 Hz, where the "bite" of a guitar lives) up or down. +100% is a 15 dB ' +
        'boost, -100% a 15 dB cut.',
      low: '-100 to -50%: dark and muffled.',
      mid: '0%: neutral.',
      high: '+50 to +100%: an aggressive, buzzing snarl. All the way up, with Low all the way up, is the chainsaw.',
      sensibleRange: '+50 to +100% for the chainsaw sound.',
    }),
    {
      id: 'level',
      label: 'Level',
      kind: 'number',
      unit: 'dB',
      min: -40,
      max: 0,
      default: -29,
      step: 0.5,
      bindable: true,
      docs: {
        what:
          'The volume at the very end. This block makes a VERY loud signal, so Level starts far below 0 dB: at the ' +
          'default (-29 dB) the loudest moments of the built-in guitar riff reach about -12 dB.',
        low: '-40 to -32 dB: quieter than the clean guitar.',
        mid: '-29 to -23 dB: the loudest moments match a clean guitar, but it sounds louder because it never fades.',
        high: '-15 to 0 dB: the end of the block clips flat: harsh, and far louder than anything else in the patch.',
        sensibleRange: '-35 to -23 dB.',
      },
    },
  ],
  // Worst case (every setting bound to a pot, 48 kHz). See packages/graph/test/audio/metal-blocks-audio.test.ts.
  cost: { instructions: 94, coreRegs: 13 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'A buzzing, saw-like metal distortion with a huge low end and a snarling upper middle.',
    hearIt: { source: 'guitar-riff' },
    realWorld:
      'This is the buzzing "chainsaw" tone of early Swedish death metal: very high gain with the bass and the ' +
      'upper-middle EQ turned all the way up. It is also used in crust punk, grindcore and doom for a thick, ' +
      'raw, fuzzy wall of sound.',
    tryThis: [
      'Play the riff with every EQ band at 0%, then turn Low and High all the way up. Hear the plain distortion turn into the chainsaw.',
      'Set Drive to 20%, then to 100%. Hear crunch turn into a buzzing wall where every note sustains.',
      'Pull Mid down to -100% with Low and High at +100%. The sound gets even more scooped and aggressive, but quieter in a band mix.',
    ],
    underTheHood: {
      concept:
        'The guitar first loses a little of its deepest bass (a 150 Hz high-pass), so the distortion stays ' +
        'clear. Then it goes through two distortion stages in a row. Each turns the sound up by the Drive amount ' +
        'and rounds off everything that would go past the top (soft clipping, the curve the Drive block uses), ' +
        'with a 5 kHz low-pass between them and a 7 kHz low-pass after, to calm the fizz. Three tone bands then ' +
        'boost or cut 100 Hz, 650 Hz and 1600 Hz (state-variable filters); a cut is narrower than a boost and reaches ' +
        'the full 15 dB only right at its centre. Clipping this hard creates overtones ' +
        'above half the sample rate, which fold back down as quiet, out-of-tune "aliasing" fizz. The low-passes ' +
        'reduce it but cannot remove what has already folded down; the chip has no room to run the clipper at ' +
        'a higher sample rate. These frequencies and gains are our own voicing in the spirit of the style, not ' +
        'copied from any circuit. Every setting can follow a pot: the chip turns Drive and the EQ settings into ' +
        'gains with its EXP2 (2 to the power) instruction while the pedal runs.',
      diagram:
        'In -> [high-pass 150 Hz] -> x drive -> [clip] -> [low-pass 5 kHz] -> x drive -> [clip] -> ' +
        '[low-pass 7 kHz] -> [Low 100 Hz] -> [Mid 650 Hz] -> [High 1.6 kHz] -> x level -> Out',
    },
    commonMistakes: [
      'Turning Level up to 0 dB: this block is far louder than a clean guitar, and with Low and High boosted the end of the block clips flat. Start from the default Level (-29 dB) and turn it up only as far as you need.',
      'Putting it after a reverb or an echo: the distortion turns the echoes into mush. Distort first, then add echo or reverb.',
      'Expecting it to clean up when you play softly at high Drive: at 80% and up, soft and hard playing sound almost the same. Use 20 to 40% for a sound that reacts to your touch.',
    ],
    related: { blocks: ['dyn.metal', 'dyn.drive', 'dyn.gate', 'filter.svf'], lessons: ['u2-l4-boost-drive'] },
  },
  ui: { icon: 'drive' },
};
