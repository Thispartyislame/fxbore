import type { BlockDef } from '@fxstudio/contracts';
import { codegen } from './codegen.ts';

export const ioInput: BlockDef = {
  type: 'io.input',
  version: 1,
  category: 'io',
  title: 'Input',
  inputs: [],
  outputs: [
    { id: 'l', label: 'Left', type: 'audio' },
    { id: 'r', label: 'Right', type: 'audio' },
  ],
  params: [],
  cost: { instructions: 2, coreRegs: 2 },
  codegen,
  docs: {
    oneLiner: 'Brings the sound from your guitar into the patch so the other blocks can work on it.',
    hearIt: { source: 'guitar-clean-loop' },
    realWorld:
      'Every effect pedal starts with an input jack. Mono pedals use one side only; stereo pedals and studio ' +
      'effects use both left and right. This block is the start of every signal chain you will build.',
    tryThis: [
      'Wire Input Left straight to Output Left and press play. You should hear the guitar loop exactly as it went in.',
      'Now unplug the wire. Silence! Nothing reaches the output unless a wire carries it there.',
      'Wire Input Left to both Output Left and Output Right (use two wires) to send a mono guitar to both speakers.',
    ],
    underTheHood: {
      concept:
        'The chip measures the voltage at its audio inputs tens of thousands of times per second. Each ' +
        'measurement is a number called a sample. Once per sample, this block copies the newest left and ' +
        'right numbers into two registers (tiny storage boxes) so the next blocks can read them.',
      diagram: 'guitar jack -> [converter] -> IN0 / IN1 -> Input block -> Left / Right wires',
    },
    commonMistakes: [
      'Forgetting to wire the Input to anything, then wondering why the effect is silent.',
      'Using only the Right output when your guitar is plugged into the left (mono) jack.',
    ],
    related: { blocks: ['io.output', 'util.gain'], lessons: ['u1-l1-signal-path'] },
  },
  ui: { icon: 'input' },
};
