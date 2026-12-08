/** The 60-second tour for experienced users, run by the same lesson engine. App UI text, not curriculum. */
import type { LessonScript } from '@fxstudio/contracts';

const step = (id: string, target: string) => ({
  id,
  textRef: id,
  actions: [{ kind: 'highlight' as const, target }],
  hints: ['', ''] as [string, string],
});

export const TOUR: LessonScript = {
  id: 'tour',
  unit: 0,
  title: 'Quick tour',
  markdown: '(built in)',
  steps: [
    step('blocks', 'palette'),
    step('canvas', 'canvas'),
    step('settings', 'inspector'),
    step('code', 'tab-code'),
    step('chip', 'tab-resources'),
    step('play', 'transport.play'),
    step('lessons', 'lessons-menu'),
  ],
};

export const TOUR_MARKDOWN = `# Quick tour

## blocks

**Blocks** live here. Drag one onto the canvas, or select it and press Enter. Search finds blocks by what they do.

## canvas

The **canvas**. Wire an output (right side of a block) to an input (left side). Colours and shapes show the signal type, and a wire that can't work tells you why.

## settings

Select a block to change its **settings** here. Point at a setting to see what it does at low, middle and high values.

## code

The **Code** tab shows the program generated from your blocks. Click a block to highlight its lines, or click a line to find its block.

## chip

**Chip usage** shows how much of the FXCore your patch needs. *Time per sample* is usually the first limit you hit.

## play

Press **▶ Play my pedal**, up here in the top bar, to hear your whole patch in the simulator. Pick the sound that goes in next to it. The pots, switches and footswitch are in the **Simulator** tab and behave like the real pedal.

## lessons

That's it. Guided **Lessons** are always here if you want them.
`;
