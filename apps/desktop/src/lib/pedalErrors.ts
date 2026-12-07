/**
 * Plain-language messages for everything that can go wrong while talking to a pedal. Each one says what
 * happened and what to do next; the backend's own words stay one click deeper (`detail`).
 *
 * Codes come from A4's `packages/programmers` (sandbox-msc.ts, intel-hex.ts). An error that isn't a
 * `ProgrammerError` (e.g. the desktop shell rejecting a command) still gets a message and a next step.
 */
import { ProgrammerError } from '../services.ts';

export interface PedalProblem {
  code: string;
  /** Short heading. */
  title: string;
  /** What happened, for a beginner. */
  message: string;
  /** What to do now. */
  next: string;
  /** The backend's own message and technical detail, for experts. */
  detail?: string;
}

interface Explanation {
  title: string;
  message: string;
  next: string;
}

const REPICK = "Press 'Look for pedals' and pick your pedal again.";

/** Every code A4's Sandbox backend can throw, plus the Intel HEX check. Tests check none is missing. */
export const PEDAL_ERRORS: Readonly<Record<string, Explanation>> = {
  PROG_SLOT_FILES_PENDING: {
    title: 'An earlier flash is not finished',
    message:
      'A program file for a slot is still on the pedal. The pedal saves it again every time it starts, so ' +
      'the app writes nothing else until that flash is finished.',
    next:
      "Answer the question below, 'Did the light turn solid green?', for that slot (or remove the file " +
      'anyway). Then try again.',
  },
  PROG_NOT_A_SANDBOX: {
    title: "That drive doesn't look like your pedal any more",
    message:
      'The drive the app was using no longer looks like a Sandbox pedal. It may have been unplugged and ' +
      'another USB drive took its place, so nothing was written.',
    next: `${REPICK} If it isn't listed, unplug it and plug it back in.`,
  },
  PROG_REMOVE_FAILED: {
    title: "The slot file couldn't be removed",
    message:
      'The app could not delete the slot file from the pedal. Until it is gone, the pedal saves that ' +
      'program again every time it starts, which wears out its memory.',
    next:
      'Check the USB cable and press your answer again. If it keeps failing, delete FILE from the ' +
      "pedal's drive yourself, in your computer's file manager.",
  },
  PROG_BAD_OUTCOME: {
    title: 'The app needs your answer first',
    message: 'The app can only tidy up after a flash once you say what the light did.',
    next: "Choose 'Yes, it turned green' or 'No, or not sure: remove the file anyway'.",
  },
  PROG_WRITE_FAILED: {
    title: "The program didn't reach the pedal",
    message: "Copying the program file to the pedal's drive failed. The pedal was not changed.",
    next: `Check the pedal is still plugged in, then try again. ${REPICK}`,
  },
  PROG_LIST_FAILED: {
    title: "The app couldn't look at the pedal's files",
    message: "Reading the list of files on the pedal's drive failed, so nothing was written.",
    next: `Check the pedal is still plugged in. ${REPICK}`,
  },
  PROG_DEVICE_GONE: {
    title: 'The pedal was unplugged',
    message: "The pedal's drive isn't there any more, so nothing was written.",
    next: `Plug the pedal back in and wait a few seconds. ${REPICK}`,
  },
  PROG_WRONG_DEVICE: {
    title: "That device isn't a Sandbox drive",
    message: 'The device picked is not a Sandbox pedal drive, so nothing was written.',
    next: REPICK,
  },
  PROG_BAD_SLOT: {
    title: "That slot doesn't exist",
    message: 'The pedal has 16 slots, numbered 0 to 15. Nothing was written.',
    next: 'Pick a slot from the list and try again.',
  },
  PROG_NO_HEX_SERIALIZER: {
    title: "The app can't make the program file",
    message: "This version of the app can't turn the patch into a program file. This is a bug in the app.",
    next: 'Use Export .hex in the Code tab instead, and please report the problem.',
  },
  HEX_MALFORMED: {
    title: 'The program file is damaged',
    message:
      "The program file the app made didn't pass its safety check, so it was not sent to the pedal. This " +
      'is a bug in the app, not your patch.',
    next: 'Your pedal was not changed. Please report the problem; the technical detail below helps.',
  },
};

const UNKNOWN: Explanation = {
  title: 'Something went wrong talking to the pedal',
  message: 'The app could not finish talking to the pedal.',
  next: `Check the pedal is plugged in and try again. ${REPICK}`,
};

/**
 * Turn anything thrown by a pedal action into a message with a next step. `fileName` names the slot file the
 * action was about (e.g. "3.hex"), so the advice can name it.
 */
export function explainPedalError(e: unknown, fileName = 'the slot file (0.hex to F.hex)'): PedalProblem {
  if (e instanceof ProgrammerError) {
    const d = e.diagnostics[0];
    const code = d?.code ?? 'PROG_UNKNOWN';
    const found = PEDAL_ERRORS[code] ?? UNKNOWN;
    const ex = { ...found, next: found.next.replace('FILE', fileName) };
    const detail = e.diagnostics.map((x) => [x.message, x.detail].filter(Boolean).join(' — ')).join('\n');
    return { code, ...ex, ...(detail ? { detail } : {}) };
  }
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return { code: 'PROG_UNKNOWN', ...UNKNOWN, detail };
}
