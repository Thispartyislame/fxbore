/**
 * The steps the "Real pedal" tab shows after each action.
 *
 * Replugging is a normal step here, not a fallback. Steve was told (secondhand, by the person who gave him the
 * Sandbox) that the pedal must be unplugged and plugged back in after a program file is copied over. That is
 * not yet tried on the pedal, so the wording says "usually needed", never "required". A4's guides in
 * `packages/programmers/src/sandbox-guide.ts` still treat replugging as "if nothing happens" (proposal in the
 * A3 report), so these lists are the app's own. The light colours are the ones A4's guides give, taken from the
 * Sandbox firmware 4.6 `code.py` (see sandbox-msc.ts); the slot question and its answers are A4's own (`ask`).
 */
import type { Slot } from '@fxstudio/contracts';
import {
  flashSteps,
  SANDBOX_NOTES,
  SANDBOX_UNVERIFIED,
  slotFileName,
  type SandboxGuide,
} from '../services.ts';

export const REPLUG_STEP =
  'Now unplug the pedal from the computer and plug it back in. This is usually needed: the pedal reads ' +
  'its program files when it starts up.';

/** Why the replug step is there, for the "not checked yet" list. */
export const REPLUG_UNVERIFIED =
  'Whether the pedal really needs unplugging after each copy. We were told it does (secondhand, not tried ' +
  "yet). The pedal's software may also restart by itself when a file changes; if it does, replugging does no " +
  'harm.';

export const AUDITION_GUIDE: SandboxGuide = {
  title: 'Audition on the pedal',
  steps: [
    "Your program was copied to the pedal. It runs from the pedal's working memory only: none of the " +
      "pedal's saved programs are changed.",
    REPLUG_STEP,
    'When it starts, the light may flash blue for a split second, then it pulses red (bright, dim, ' +
      'bright…) while your program plays.',
    'Play your guitar through the pedal to hear your program.',
    'Press Stop audition when you want the pedal to go back to its saved programs.',
  ],
};

export const STOP_GUIDE: SandboxGuide = {
  title: 'Stop the audition',
  steps: [
    "The test program was cleared from the pedal's drive.",
    REPLUG_STEP,
    'When it starts, the red light stays off and the pedal plays its saved programs again.',
  ],
};

/** After `N.hex` was written. `auditionLoaded`: output.hex still holds a test program. */
export function flashGuide(slot: Slot, auditionLoaded: boolean): SandboxGuide {
  const file = slotFileName(slot);
  const steps = [
    `Your program was copied to the pedal as ${file}.`,
    REPLUG_STEP,
    `When it starts, it saves your program into slot ${slot}. Watch the light: it may flash purple for a ` +
      'split second, then it shows solid green for about 3 seconds if the program was saved.',
    'If you see a quick red flicker instead, or no green at all, the program was not saved.',
  ];
  if (auditionLoaded) {
    steps.push(
      'Your audition is still loaded, so after the green light the pedal goes back to playing it (pulsing ' +
        'red). Press Stop audition afterwards to hear the saved programs.',
    );
  }
  steps.push(
    "Wait until the pedal's drive shows up on the computer again, then answer the question. While " +
      `${file} stays on the pedal, it saves the program again every time it starts, which wears out its ` +
      'memory, so the app removes the file once you answer.',
  );
  return { title: `Flash to slot ${slot}`, steps, ask: flashSteps(slot, auditionLoaded).ask! };
}

/** After the user answered and the slot file was removed. */
export function flashDoneGuide(slot: Slot, outcome: 'went-green' | 'remove-anyway'): SandboxGuide {
  const noReplug = "You don't need to unplug the pedal again for this.";
  return outcome === 'went-green'
    ? { title: `Slot ${slot} saved`, steps: [`Your program is saved in slot ${slot}.`, noReplug] }
    : {
        title: `Slot ${slot} not confirmed`,
        steps: [
          `The file was removed, so the pedal won't try again. Slot ${slot} may still hold its old program.`,
          noReplug,
          'To try again, press Flash once more, unplug and replug the pedal, and watch for the green light.',
        ],
      };
}

/** A4's notes and open questions that still describe replugging as a fallback (replaced below). */
export const SAYS_REPLUG_IS_FALLBACK = (text: string) => /restarts by itself|normally restarts/i.test(text);

/** Shown by the device picker: A4's notes, with the restart note replaced by the replug step. */
export const PEDAL_NOTES: readonly string[] = SANDBOX_NOTES.map((n) =>
  SAYS_REPLUG_IS_FALLBACK(n)
    ? 'The pedal reads new programs when it starts up, so after each copy you unplug it and plug it back ' +
      'in (usually needed; not yet tried on a real pedal).'
    : n,
);

/** "Not yet checked on a real pedal": the replug question first, then A4's other open questions. */
export const PEDAL_UNVERIFIED: readonly string[] = [
  REPLUG_UNVERIFIED,
  ...SANDBOX_UNVERIFIED.filter((u) => !SAYS_REPLUG_IS_FALLBACK(u)),
];
