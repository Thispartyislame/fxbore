import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const utilMixer: BlockDef = {
  type: 'util.mixer',
  version: 1,
  category: 'io',
  title: 'Dry/Wet Mixer',
  inputs: [
    { id: 'dry', label: 'Dry', type: 'audio' },
    { id: 'wet', label: 'Wet', type: 'audio' },
  ],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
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
        what: 'How much of the effect (wet) you hear compared with the untouched sound (dry).',
        low: '0%: only the dry sound, as if the effect were switched off.',
        mid: '50%: dry and wet equally loud.',
        high: '100%: only the effect.',
        sensibleRange: '20 to 50% for echoes and reverbs, 50% for chorus.',
      },
    },
  ],
  cost: { instructions: 4, coreRegs: 1 },
  codegen,
  docs: {
    oneLiner: 'Blends your untouched sound with the effect sound, so you choose how strong the effect is.',
    hearIt: { source: 'guitar-clean-loop', params: { mix: 30 } },
    realWorld:
      'Almost every echo, reverb and modulation pedal has a mix, blend or level knob. Studio engineers often ' +
      'keep the dry signal at full level and blend in just enough effect to add space.',
    tryThis: [
      'Wire Input into Dry and a Delay output into Wet. Sweep Mix from 0% to 100% and hear the echo appear.',
      'Link Mix to a Pot so one knob controls how much effect you hear.',
      'Set Mix to 50% with a Chorus on Wet and the plain Input on Dry and hear the shimmer.',
    ],
    underTheHood: {
      concept:
        'The mixer is a crossfade: out = dry + mix x (wet - dry). At 0% you get only dry, at 100% only wet, and ' +
        'in between a smooth blend. Because it crossfades instead of adding, the overall level stays about the ' +
        'same as you turn the knob.',
      diagram: 'Dry ----\\\n         (crossfade by Mix) -> Out\nWet ----/',
    },
    commonMistakes: [
      'Wiring both inputs from the same source: the mixer then has nothing to blend.',
      'Mix at 100% on an echo makes the first note disappear, because the dry sound is gone.',
    ],
    related: { blocks: ['time.delay', 'mod.chorus', 'util.gain'], lessons: [] },
  },
  ui: { icon: 'mixer' },
};
