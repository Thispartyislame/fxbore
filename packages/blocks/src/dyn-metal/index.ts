import type { BlockDef, ParamDef } from '@fxstudio/contracts';
import { codegen, METAL_MID_MAX_HZ, METAL_MID_MIN_HZ } from './codegen.ts';

/** An EQ setting: -100% (cut 15 dB) to +100% (boost 15 dB), 0% flat. */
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

export const dynMetal: BlockDef = {
  type: 'dyn.metal',
  version: 1,
  category: 'dynamics',
  title: 'Scooped Metal',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'drive',
      label: 'Distortion',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 100,
      default: 70,
      step: 1,
      bindable: true,
      docs: {
        what:
          'How hard the guitar is pushed into the two clippers. 0% adds 3 dB before each one, 100% adds 36 dB ' +
          'before each one (72 dB in total): a lot more than an ordinary overdrive.',
        low: '0 to 20%: hard-rock crunch that still reacts to how hard you pick.',
        mid: '40 to 70%: tight, saturated metal rhythm.',
        high: '80 to 100%: maximum sustain for solos; noise and string squeaks get loud too.',
        sensibleRange: '50 to 80%. Put a Noise Gate before it at high settings.',
      },
    },
    band('low', 'Low', 40, {
      what:
        'Turns the bass below about 120 Hz up or down after the distortion. +100% is a 15 dB boost, -100% a ' +
        '15 dB cut, 0% leaves it alone. A cut is the mirror image of a boost. From a pot, cuts use a short ' +
        'formula (an approximation), measured within 0.11 dB of the fixed setting.',
      low: '-100 to -50%: thin, with no weight on palm mutes.',
      mid: '0 to +30%: tight and punchy.',
      high: '+60 to +100%: a big, heavy bottom end that can boom in a small room.',
      sensibleRange: '0 to +60%.',
    }),
    band('high', 'High', 30, {
      what:
        'Turns the treble above about 3000 Hz up or down. +100% is a 15 dB boost, -100% a 15 dB cut, 0% leaves ' +
        'it alone. A cut is the mirror image of a boost. From a pot, cuts use a short formula (an ' +
        'approximation), measured within 0.11 dB of the fixed setting.',
      low: '-100 to -50%: dark and woolly.',
      mid: '0 to +30%: clear pick attack.',
      high: '+60 to +100%: sharp and fizzy; can sound harsh through headphones.',
      sensibleRange: '0 to +50%.',
    }),
    band('mid', 'Mid Level', -60, {
      what:
        'Turns a band of middle frequencies up or down, centred on Mid Frequency. +100% is a 15 dB boost, -100% ' +
        'a 15 dB cut. Cutting it is the "scooped" sound.',
      low: '-100 to -50%: the classic scooped metal sound, huge alone, but it can vanish in a band mix.',
      mid: '0%: no change at all.',
      high: '+50 to +100%: a thick, pushy sound that cuts through other instruments; good for solos.',
      sensibleRange: '-70 to -30% for scooped rhythm, +30 to +70% for solos.',
    }),
    {
      id: 'freq',
      label: 'Mid Frequency',
      kind: 'number',
      unit: 'Hz',
      min: METAL_MID_MIN_HZ,
      max: METAL_MID_MAX_HZ,
      default: 800,
      taper: 'log',
      bindable: true,
      docs: {
        what:
          'Where the Mid Level band sits, from 200 Hz (low and warm) to 5000 Hz (high and sharp). The band reaches ' +
          'exactly the Mid Level amount at this frequency. High up, the boost leans a little higher: its loudest ' +
          'point is 1.5% above at 1000 Hz, 7.5% above at 3000 Hz and 12% above at 4500 Hz. When a pot moves it, ' +
          'the chip works the filter setting out while it plays with a short formula (an approximation); we ' +
          'measured it within 0.01 dB of the fixed setting. Pick the Log curve for a pot so it sweeps more evenly ' +
          'through the octaves.',
        low: '200 to 400 Hz: the body and "thump" of the guitar.',
        mid: '500 to 1000 Hz: the honk in the middle; cutting here gives the scooped sound.',
        high: '2000 to 5000 Hz: the bite and pick attack.',
        sensibleRange: '500 to 1000 Hz with a cut for rhythm, 1000 to 2000 Hz with a boost for solos.',
      },
    },
    {
      id: 'level',
      label: 'Level',
      kind: 'number',
      unit: 'dB',
      min: -40,
      max: 0,
      default: -18.5,
      step: 0.5,
      bindable: true,
      docs: {
        what:
          'The volume at the very end. This block makes a VERY loud signal, so Level starts well below 0 dB: at ' +
          'the default (-18.5 dB) the loudest moments of the built-in guitar riff reach about -12 dB.',
        low: '-40 to -25 dB: quieter than the clean guitar.',
        mid: '-18.5 to -12.5 dB: the loudest moments match a clean guitar, but it sounds louder because it never fades.',
        high: '-6 to 0 dB: the end of the block clips flat: harsh, and far louder than anything else in the patch.',
        sensibleRange: '-25 to -12 dB.',
      },
    },
  ],
  // Worst case (every setting bound to a pot, 48 kHz). See packages/graph/test/audio/metal-blocks-audio.test.ts.
  // ADR-030: +5 instructions and +1 register for the DC blocker after the clippers.
  cost: { instructions: 116, coreRegs: 13 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner:
      'Very high-gain metal distortion with a tight low end and a sweepable middle you can scoop out.',
    hearIt: { source: 'guitar-riff' },
    realWorld:
      'This is the sound of modern scooped high-gain metal: thrash and death-metal rhythm guitar with the middle ' +
      'cut out, tight palm mutes and lots of sustain. With the middle boosted instead, it is a heavy lead sound ' +
      'for solos. It is also used in hardcore and industrial music.',
    tryThis: [
      'Set Mid Level to -100% and sweep Mid Frequency from 200 Hz to 5000 Hz. Hear the hole in the sound move from the body up to the bite.',
      'Switch Mid Level from -60% (rhythm) to +60% (lead) with the same Mid Frequency. Hear the sound jump forward.',
      'Put a Pot on Distortion and play the riff while turning it from 0% to 100%: crunch turns into full saturation.',
    ],
    underTheHood: {
      concept:
        'The guitar first loses most of its low bass (a 250 Hz high-pass), so the distortion stays tight on ' +
        'low notes; the bass comes back afterwards with the Low control. Then it goes through two distortion ' +
        'stages in a row. Each turns the sound up by the Distortion amount and rounds off everything that would ' +
        'go past the top (soft clipping, the curve the Drive block uses), with a 6 kHz low-pass between them and ' +
        'a 7.5 kHz low-pass after, to calm the fizz. Low and High are shelving EQs (like bass and treble knobs). ' +
        'The mid band is a state-variable filter whose centre you can move: a parametric EQ; its cut is narrower ' +
        'than its boost. Clipping this hard ' +
        'creates overtones above half the sample rate, which fold back down as quiet, out-of-tune "aliasing" ' +
        'fizz. The low-passes reduce it but cannot remove what has already folded down; the chip has no room to ' +
        'run the clipper at a higher sample rate. These frequencies and gains are our own voicing in the spirit ' +
        'of the style, not copied from any circuit. Every setting can follow a pot: the chip turns Distortion ' +
        'and the EQ settings into gains with its EXP2 (2 to the power) instruction while the pedal runs.',
      diagram:
        'In -> [high-pass 250 Hz] -> x distortion -> [clip] -> [low-pass 6 kHz] -> x distortion -> [clip] -> ' +
        '[low-pass 7.5 kHz] -> [Low shelf] -> [Mid peak at Mid Frequency] -> [High shelf] -> x level -> Out',
    },
    commonMistakes: [
      'Turning Level up to 0 dB: this block is far louder than a clean guitar, and with Low or High boosted the end of the block clips flat. Start from the default Level (-18.5 dB) and turn it up only as far as you need.',
      'Scooping the mids all the way (-100%) for a band: it sounds huge alone but disappears behind bass and drums. Try -30% to -50%.',
      'Using lots of Distortion without a Noise Gate: at 72 dB of gain every bit of hum and string noise becomes a loud hiss between notes. Put a Noise Gate before this block.',
    ],
    related: {
      blocks: ['dyn.chainsaw', 'dyn.gate', 'filter.shelf', 'filter.svf'],
      lessons: ['u2-l4-boost-drive'],
    },
  },
  ui: { icon: 'drive' },
};
