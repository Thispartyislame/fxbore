import type { BlockDef } from '@fxstudio/contracts';
import { codegen, MULTITAP_TIME_MAX, MULTITAP_TIME_MIN } from './codegen.ts';

export const timeMultitap: BlockDef = {
  type: 'time.multitap',
  version: 1,
  category: 'time',
  title: 'Multi-Tap Echo',
  inputs: [{ id: 'in', label: 'In', type: 'audio' }],
  outputs: [{ id: 'out', label: 'Echoes', type: 'audio' }],
  params: [
    {
      id: 'time',
      label: 'Time',
      kind: 'number',
      unit: 'ms',
      min: MULTITAP_TIME_MIN,
      max: MULTITAP_TIME_MAX,
      default: 300,
      step: 1,
      bindable: true,
      docs: {
        what: 'When the last echo of each group comes back. The other echoes are spread evenly before it.',
        low: '20 to 80 ms: the echoes blur into a rattling, roomy thickening.',
        mid: '120 to 200 ms: quick, bouncing rhythmic patterns.',
        high: '250 to 300 ms: a clear, spread-out rhythm of separate echoes.',
        sensibleRange: '100 to 300 ms. Link it to Tap Tempo to lock the rhythm to the song.',
      },
    },
    {
      id: 'taps',
      label: 'Echoes',
      kind: 'enum',
      unit: 'none',
      default: '3',
      options: [
        { value: '2', label: '2 echoes' },
        { value: '3', label: '3 echoes' },
        { value: '4', label: '4 echoes' },
      ],
      bindable: true,
      docs: {
        what: 'How many echoes each note makes before the pattern repeats.',
        low: '2: a simple "da-dum" double echo.',
        mid: '3: a triplet-like rolling pattern.',
        high: '4: a busy, galloping pattern of four even echoes.',
        sensibleRange:
          '3 or 4 for rhythmic patterns, 2 for a subtle double. On a pot, the thirds of its turn pick 2, 3 and 4; on a switch, off and on pick two of them. Every count is then worked out at once, which costs more of the chip.',
      },
    },
    {
      id: 'fade',
      label: 'Fade',
      kind: 'number',
      unit: '%',
      min: 10,
      max: 100,
      default: 70,
      step: 1,
      bindable: true,
      docs: {
        what: 'How loud each echo is compared with the one before it.',
        low: '10 to 30%: only the first echo is clear, the rest are faint.',
        mid: '60 to 80%: a natural pattern that fades away.',
        high: '100%: every echo in the group is just as loud.',
        sensibleRange: '50 to 90%.',
      },
    },
    {
      id: 'feedback',
      label: 'Repeats',
      kind: 'number',
      unit: '%',
      min: 0,
      max: 80,
      default: 20,
      step: 1,
      bindable: true,
      docs: {
        what: 'How much of the last echo is sent back in, so the whole pattern plays again, quieter.',
        low: '0%: the pattern plays once.',
        mid: '20 to 40%: the pattern repeats a few times as it fades.',
        high: '60 to 80%: the patterns pile up into a dense wash.',
        sensibleRange: '0 to 40% for clear patterns.',
      },
    },
  ],
  // Unbound: up to 22 instructions, 3 core registers. Fade on a control: up to +4 and +2 (f^2, f^3). Echoes on a
  // control: every count is built and one picked. Everything on controls: 70 and 10 (ADR-030: half-level echoes
  // and the feedback write rounded toward zero).
  cost: { instructions: 70, coreRegs: 10, delayWords: 14402 },
  codegen,
  breaksCycles: true,
  docs: {
    oneLiner: 'Makes several echoes in a rhythm from every note, like a bouncing ball.',
    hearIt: { source: 'guitar-note', params: { time: 300, taps: '4', fade: 75, feedback: 20 } },
    realWorld:
      'Multi-tap echoes come from old tape echo machines with several playback heads. They are used for ' +
      'rhythmic delay parts in rock, dub and ambient music, and for the "galloping" echo patterns of surf guitar.',
    tryThis: [
      'Play the single note with 4 echoes and Time at 300 ms. Count the four echoes after the note.',
      'Set Fade to 100% and Repeats to 0%. Every echo in the pattern is equally loud and the pattern plays once.',
      'Set Time to 40 ms: the echoes melt together into a short, roomy sound.',
    ],
    underTheHood: {
      concept:
        "The block keeps the last 300 ms of sound in the chip's echo memory and listens back to it at several " +
        'points (taps) at once. With 4 echoes and Time at 300 ms, the taps are 75, 150, 225 and 300 ms back. ' +
        'The first tap is played at half loudness and each later one is made quieter again by the Fade amount. ' +
        'They are added together, and part of the last tap is written back into the memory so the pattern repeats.',
      diagram:
        'In -> (+) -> [echo memory] -> taps at 1/n, 2/n ... n/n of Time -> x fade -> sum -> Echoes;  last tap x Repeats -> (+)',
    },
    commonMistakes: [
      'Plugging only the Echoes output into the Output: you hear the echoes but not your playing. Use a Mixer.',
      'Each echo starts at half the loudness of your playing, so the pattern is not louder than you. With Repeats high and Fade at 100%, long held notes can still stack up and distort: turn Repeats or Fade down.',
      'Using it together with a long Delay: both need lots of echo memory, and the chip may run out.',
    ],
    related: {
      blocks: ['time.delay', 'time.pingpong', 'util.mixer', 'control.tap'],
      lessons: ['u2-l2-delay'],
    },
  },
  ui: { icon: 'delay' },
};
