import type { Slot } from '@fxstudio/contracts';
import { slotFileName } from './sandbox-names.ts';

/**
 * Plain-language steps shown after each Sandbox action. Every light colour and timing here comes from
 * Sandbox-FXCore `firmware/disk-hid/src/code.py` v4.6 (MIT, read locally; see sandbox-msc.ts for the
 * function-by-function citations). Anything not in that code is listed in `SANDBOX_UNVERIFIED`.
 *
 * Unplugging and replugging the pedal is a normal step after every copy, worded "usually needed". The person
 * who gave Steve his Sandbox (a programmer he met at a pedal show) told him the pedal must be power-cycled after a
 * program file is copied over. That is secondhand and not yet tried on the pedal (SANDBOX_UNVERIFIED[0]). It fits `code.py` v4.6: `main()` looks for the files once, at
 * start-up (`find_valid_hex_files()` at line 1328, before the `while True:` loop at line 1357), and the loop
 * never looks at the drive again.
 */
export interface SandboxGuide {
  title: string;
  /** Show in order, one per line. */
  steps: readonly string[];
  /** For the flash flow: the question to ask once the user has watched the light, and the two answers. */
  ask?: { question: string; yes: string; no: string };
}

/** A normal step after every copy, not a fallback. */
export const REPLUG_STEP =
  'Now unplug the pedal from the computer and plug it back in. This is usually needed: the pedal reads ' +
  'its program files only when it starts up.';

export const AUDITION_STEPS: SandboxGuide = {
  title: 'Audition on the pedal',
  steps: [
    "Your program was copied to the pedal. It runs from the pedal's working memory only: none of the " +
      "pedal's saved programs are changed.",
    REPLUG_STEP,
    'When it starts, it loads your program. The light may flash blue for a split second, then it pulses red ' +
      '(bright, dim, bright…) while your program plays.',
    'Play your guitar through the pedal to hear your program.',
    'Press Stop when you want the pedal to go back to its saved programs.',
  ],
};

export const STOP_STEPS: SandboxGuide = {
  title: 'Stop the audition',
  steps: [
    "The test program was cleared from the pedal's drive.",
    REPLUG_STEP,
    'When it starts, the red light stays off and the pedal plays its saved programs again.',
  ],
};

/** Steps after `N.hex` was written. `auditionLoaded`: `output.hex` still holds a program. */
export function flashSteps(slot: Slot, auditionLoaded: boolean): SandboxGuide {
  const file = slotFileName(slot);
  const steps = [
    `Your program was copied to the pedal as ${file}.`,
    REPLUG_STEP,
    `When it starts, it saves your program into slot ${slot}. Watch the light: it may flash purple for a ` +
      'split second, then it shows solid green for about 3 seconds if the program was saved. Then the green ' +
      'goes out.',
    'If you see a quick red flicker instead, or no green at all, the program was not saved.',
  ];
  if (auditionLoaded) {
    steps.push(
      'Your audition is still loaded, so after the green light the pedal goes back to playing it (pulsing ' +
        'red). Press Stop afterwards to hear the saved programs.',
    );
  }
  steps.push(
    `Wait until the pedal's drive shows up on the computer again, then tell the app what you saw. While ` +
      `${file} stays on the pedal, the pedal saves it again every time ` +
      'it starts, which wears out its memory, so the app removes the file once you answer.',
  );
  return {
    title: `Flash to slot ${slot}`,
    steps,
    ask: {
      question: 'Did the light turn solid green?',
      yes: 'Yes, it turned green',
      no: 'No, or not sure: remove the file anyway',
    },
  };
}

/**
 * Steps after the user answered and the slot file was removed. No replug: `code.py` v4.6 reads the slot files
 * only at start-up (`main()`, `find_valid_hex_files()` at line 1328, before the `while True:` loop at line
 * 1357, which never lists the drive), so removing one changes nothing until the next start, which then simply
 * doesn't find it.
 */
export function flashConfirmedSteps(slot: Slot, outcome: 'went-green' | 'remove-anyway'): SandboxGuide {
  const noReplug =
    "You don't need to unplug the pedal again for this. Removing the file doesn't change any slot.";
  return outcome === 'went-green'
    ? {
        title: `Slot ${slot} saved`,
        steps: [`Your program is saved in slot ${slot}.`, noReplug],
      }
    : {
        title: `Slot ${slot} not confirmed`,
        steps: [
          `The file was removed, so the pedal won't try again. Slot ${slot} may still hold its old program.`,
          noReplug,
          'To try again, press Flash once more, unplug and replug the pedal, and watch for the green light.',
        ],
      };
}

/** Shown next to the device picker (ProgrammerBackend.notes, ADR-010). */
export const SANDBOX_NOTES: readonly string[] = [
  'Use Audition while you experiment: it plays your program without saving it. Flash saves it into one of ' +
    "the pedal's 16 slots.",
  'The pedal reads new programs only when it starts up, so after each copy you unplug it and plug it back in ' +
    '(usually needed).',
  'The pedal cannot send programs back, so the app cannot check what is saved in each slot. After a flash, ' +
    'watch for the green light.',
  // Source: docs/FXCORE_FACTS.md (FXCore_DS_V1 p.5: FLASH endurance ~10,000 erase/write cycles).
  'Each flash wears the chip a little (about 10,000 writes in its life). The app removes each slot file ' +
    "once you confirm the green light, so it isn't saved again at every start.",
];

/** Behaviour the guides depend on that nobody has checked on a real pedal yet (STATUS "Questions for Steve"). */
export const SANDBOX_UNVERIFIED: readonly string[] = [
  'That the pedal needs unplugging and replugging after each copy. This comes from what the programmer who ' +
    'gave Steve the pedal told him; nobody has tried it on a real pedal yet. The firmware does read its files only ' +
    'at start-up. It may also restart by itself when a file changes (CircuitPython can do that). If it does, ' +
    'replugging after an audition does no harm, and after a flash the slot is just saved one extra time.',
  'Whether unplugging the USB cable restarts the pedal if a power supply is also plugged into it.',
  'Whether a file written as lower-case "output.hex" by Windows/macOS reaches the firmware with that exact ' +
    'name (the firmware compares it case-sensitively).',
  'Which slot number the pedal\'s own program selector shows for "slot N" (the firmware calls them ' +
    'locations 0x0..0xF).',
  'That the status light is visible from outside the enclosure, and whether CircuitPython shows colours of ' +
    'its own on it while restarting (it does on boards that declare a status light; the Sandbox build is ' +
    'not in the repository).',
];
