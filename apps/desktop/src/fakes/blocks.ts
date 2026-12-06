/**
 * FAKE block library for UI development (A3). Shaped like real `BlockDef`s from @fxstudio/blocks (A2).
 * The codegen below emits PLACEHOLDER pseudo-instructions, not real FXCore mnemonics (rule zero).
 * Swap for the real library in `src/services.ts`.
 */
import type { BlockDef, BlockType, CodegenContext } from '@fxstudio/contracts';

const noDemo = { source: 'clip:di-guitar' };

export const inputBlock: BlockDef = {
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
  cost: { instructions: 0 },
  codegen(ctx: CodegenContext) {
    ctx.comment('Guitar comes in here');
  },
  docs: {
    oneLiner: 'Where your guitar signal enters the pedal.',
    hearIt: noDemo,
    realWorld: 'Every pedal has an input jack. This block is that jack.',
    tryThis: ['Wire Input straight to Output and press Play: you hear the clean sound.'],
    underTheHood: { concept: 'Reads the audio converter (ADC) once per sample.' },
    commonMistakes: ['Forgetting to connect Input to anything, so the pedal is silent.'],
    related: { blocks: ['io.output'], lessons: [] },
  },
};

export const outputBlock: BlockDef = {
  type: 'io.output',
  version: 1,
  category: 'io',
  title: 'Output',
  inputs: [
    { id: 'l', label: 'Left', type: 'audio' },
    { id: 'r', label: 'Right', type: 'audio' },
  ],
  outputs: [],
  params: [],
  cost: { instructions: 2 },
  codegen(ctx: CodegenContext) {
    ctx.emit('fake.write', ctx.output('l'), ctx.input('l'));
    ctx.emit('fake.write', ctx.output('r'), ctx.input('r'));
  },
  docs: {
    oneLiner: 'Where the finished sound leaves the pedal, towards your amp.',
    hearIt: noDemo,
    realWorld: 'The output jack of every pedal.',
    tryThis: ['Disconnect the wire into Output: the pedal goes quiet.'],
    underTheHood: { concept: 'Writes one value per sample to the audio converter (DAC).' },
    commonMistakes: ['Sending a signal that is too loud: it clips and sounds harsh.'],
    related: { blocks: ['io.input'], lessons: [] },
  },
};

export const gainBlock: BlockDef = {
  type: 'io.gain',
  version: 1,
  category: 'io',
  title: 'Gain',
  inputs: [
    { id: 'in', label: 'In', type: 'audio' },
    { id: 'amount', label: 'Amount', type: 'control' },
  ],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'gain',
      label: 'Gain',
      kind: 'number',
      unit: 'dB',
      min: -60,
      max: 24,
      step: 0.5,
      default: 0,
      taper: 'linear',
      bindable: true,
      docs: {
        what: 'How much louder or quieter the sound gets.',
        low: 'Very quiet, almost silent.',
        mid: 'Around 0 dB the sound passes through unchanged.',
        high: 'Much louder. Push too far and it clips (crunchy distortion).',
        sensibleRange: '-12 dB to +12 dB',
      },
    },
  ],
  cost: { instructions: 3, coreRegs: 1 },
  codegen(ctx: CodegenContext) {
    ctx.comment('Multiply the signal by the gain');
    ctx.emit('fake.read', ctx.input('in'));
    ctx.emit('fake.mul', ctx.param('gain'));
    ctx.emit('fake.write', ctx.output('out'));
  },
  docs: {
    oneLiner: 'Turns the volume up or down.',
    hearIt: { source: 'clip:di-guitar', params: { gain: 12 } },
    realWorld: 'A clean boost pedal is just a gain block with a knob.',
    tryThis: ['Set the gain to +18 dB and listen for clipping.', 'Set it to -20 dB: the sound gets quiet.'],
    underTheHood: { concept: 'Each sample is multiplied by a number. +6 dB is roughly twice as loud.' },
    commonMistakes: ['Too much gain makes the signal clip.'],
    related: { blocks: ['control.pot'], lessons: [] },
  },
};

export const potBlock: BlockDef = {
  type: 'control.pot',
  version: 1,
  category: 'control',
  title: 'Pot (knob)',
  inputs: [],
  outputs: [{ id: 'out', label: 'Value', type: 'control' }],
  params: [
    {
      id: 'index',
      label: 'Which knob',
      kind: 'enum',
      unit: 'none',
      default: '0',
      options: [0, 1, 2, 3, 4, 5].map((i) => ({ value: String(i), label: `Knob ${i + 1}` })),
      bindable: false,
      docs: {
        what: 'Which of the six knobs on the pedal this block reads.',
        low: 'Knob 1 is usually the leftmost.',
        mid: 'Knobs 3-4 sit in the middle.',
        high: 'Knob 6 is usually the rightmost.',
        sensibleRange: 'Any knob that is not already used.',
      },
    },
    {
      id: 'taper',
      label: 'Taper',
      kind: 'enum',
      unit: 'none',
      default: 'linear',
      options: [
        { value: 'linear', label: 'Linear' },
        { value: 'log', label: 'Log (audio)' },
        { value: 'antilog', label: 'Anti-log' },
      ],
      bindable: false,
      docs: {
        what: 'How the value changes as you turn the knob.',
        low: 'Linear: half-way round gives half the value.',
        mid: 'Log: slow at first, fast near the end. Feels natural for volume.',
        high: 'Anti-log: fast at first, slow at the end.',
        sensibleRange: 'Log for volume, linear for most others.',
      },
    },
    {
      id: 'smoothing',
      label: 'Smoothing',
      kind: 'number',
      unit: 'ms',
      min: 0,
      max: 200,
      step: 1,
      default: 20,
      bindable: false,
      docs: {
        what: 'How gently the value follows the knob, to avoid zipper noise.',
        low: 'Instant: you may hear crackles when you turn it.',
        mid: 'Smooth and still responsive.',
        high: 'Slow and lazy: the sound glides behind the knob.',
        sensibleRange: '10 ms to 50 ms',
      },
    },
  ],
  cost: { instructions: 2, coreRegs: 1 },
  codegen(ctx: CodegenContext) {
    ctx.comment('Read and smooth the knob');
    ctx.emit('fake.pot', ctx.alloc('smooth', { cls: 'coreReg', lifetime: 'persistent' }));
    ctx.emit('fake.write', ctx.output('out'));
  },
  docs: {
    oneLiner: 'A knob on the pedal. Its position becomes a number from 0 to 1.',
    hearIt: noDemo,
    realWorld: 'Every knob on every pedal: volume, tone, drive, rate...',
    tryThis: ['Wire it into the Amount input of a Gain block and turn knob 1.'],
    underTheHood: { concept: 'The knob voltage is measured (12-bit) and smoothed so it does not crackle.' },
    commonMistakes: ['Using the same knob twice for different jobs.'],
    related: { blocks: ['io.gain'], lessons: [] },
  },
};

export const switchBlock: BlockDef = {
  type: 'control.switch',
  version: 1,
  category: 'control',
  title: 'Switch',
  inputs: [],
  outputs: [{ id: 'out', label: 'On/Off', type: 'logic' }],
  params: [
    {
      id: 'index',
      label: 'Which switch',
      kind: 'enum',
      unit: 'none',
      default: '0',
      options: [0, 1, 2, 3, 4].map((i) => ({ value: String(i), label: `Switch ${i + 1}` })),
      bindable: false,
      docs: {
        what: 'Which of the five switches this block reads.',
        low: 'Switch 1.',
        mid: 'Switch 3.',
        high: 'Switch 5.',
        sensibleRange: 'Any free switch.',
      },
    },
  ],
  cost: { instructions: 1 },
  codegen(ctx: CodegenContext) {
    ctx.emit('fake.sw', ctx.output('out'));
  },
  docs: {
    oneLiner: 'A switch on the pedal: it is either on or off.',
    hearIt: noDemo,
    realWorld: 'Mode switches, like "bright" or "short/long".',
    tryThis: ['Use a switch to pick between two sounds.'],
    underTheHood: { concept: 'Reads one bit of the switch register.' },
    commonMistakes: ['Wiring an on/off signal where a smooth 0-1 value is expected.'],
    related: { blocks: ['control.pot'], lessons: [] },
  },
};

export const lowpassBlock: BlockDef = {
  type: 'filter.lowpass',
  version: 1,
  category: 'filter',
  title: 'Tone (low-pass)',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', type: 'audio' }],
  params: [
    {
      id: 'freq',
      label: 'Cutoff',
      kind: 'number',
      unit: 'Hz',
      min: 100,
      max: 12000,
      step: 10,
      default: 2000,
      taper: 'log',
      bindable: true,
      docs: {
        what: 'Above this pitch, sounds get quieter. It makes the tone darker.',
        low: 'Very dark and muffled, like playing under a blanket.',
        mid: 'Warm, with the fizz taken off.',
        high: 'Bright and open, almost unchanged.',
        sensibleRange: '800 Hz to 6000 Hz',
      },
    },
  ],
  cost: { instructions: 4, coreRegs: 1, mregs: 1 },
  codegen(ctx: CodegenContext) {
    ctx.comment('One-pole low-pass filter');
    const state = ctx.alloc('z', { cls: 'mreg', lifetime: 'persistent' });
    ctx.emit('fake.read', ctx.input('in'));
    ctx.emit('fake.lerp', state, ctx.param('freq'));
    ctx.emit('fake.store', state);
    ctx.emit('fake.write', ctx.output('out'));
  },
  docs: {
    oneLiner: 'Makes the sound darker by turning down the high, fizzy part.',
    hearIt: { source: 'clip:di-guitar', params: { freq: 600 } },
    realWorld: 'The tone knob on most overdrive pedals and guitars.',
    tryThis: ['Sweep the cutoff from high to low and listen to the treble disappear.'],
    underTheHood: { concept: 'Each output sample is a blend of the new input and the previous output.' },
    commonMistakes: ['Setting the cutoff so low that the guitar sounds like it is underwater.'],
    related: { blocks: ['io.gain'], lessons: [] },
  },
};

const all = [inputBlock, outputBlock, gainBlock, lowpassBlock, potBlock, switchBlock];

export const FAKE_BLOCKS: ReadonlyMap<BlockType, BlockDef> = new Map(all.map((b) => [b.type, b]));
