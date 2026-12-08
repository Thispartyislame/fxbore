/**
 * Live guitar (ADR-018): the plain-words side of playing an audio interface input through the simulated chip.
 * Settings that are remembered, error texts with a next step, the delay readout and the input meter scale.
 * No browser APIs here, so Node tests can check every text.
 */
import type { AudioSource } from '@fxstudio/contracts';
import {
  LIVE_GAIN_MAX_DB,
  LIVE_GAIN_MIN_DB,
  type LiveInputChoice,
  type LiveInputErrorCode,
} from '@fxstudio/audio';

export { LIVE_GAIN_MAX_DB, LIVE_GAIN_MIN_DB };
export type { LiveInputChoice, LiveInputErrorCode };

/** "What goes in" key for a live interface input (the device, input and trim come from the live settings). */
export const LIVE_SOURCE_KEY = 'live';
export const isLiveKey = (key: string) => key === LIVE_SOURCE_KEY;

/** What the user picked, remembered between runs (never opened at start-up: opening needs a click). */
export interface LiveSettings {
  /** '' = nothing picked yet. */
  deviceId: string;
  /** The name the device had when it was picked, to find it again if its id changes. */
  label: string;
  input: LiveInputChoice;
  gainDb: number;
}

export const LIVE_SETTINGS_KEY = 'fxstudio.liveInput';
export const DEFAULT_LIVE_SETTINGS: LiveSettings = { deviceId: '', label: '', input: 1, gainDb: 0 };

export function clampTrimDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(LIVE_GAIN_MAX_DB, Math.max(LIVE_GAIN_MIN_DB, Math.round(db * 10) / 10));
}

const isChoice = (v: unknown): v is LiveInputChoice => v === 1 || v === 2 || v === 'stereo';

export function loadLiveSettings(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
): LiveSettings {
  try {
    const raw = storage?.getItem(LIVE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_LIVE_SETTINGS };
    const v = JSON.parse(raw) as Partial<Record<keyof LiveSettings, unknown>>;
    return {
      deviceId: typeof v.deviceId === 'string' ? v.deviceId : '',
      label: typeof v.label === 'string' ? v.label : '',
      input: isChoice(v.input) ? v.input : 1,
      gainDb: typeof v.gainDb === 'number' ? clampTrimDb(v.gainDb) : 0,
    };
  } catch {
    return { ...DEFAULT_LIVE_SETTINGS };
  }
}

export function saveLiveSettings(
  s: LiveSettings,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(LIVE_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Storage blocked: the choice just isn't remembered.
  }
}

/** The engine source for the live settings. */
export function liveSource(s: LiveSettings): Extract<AudioSource, { kind: 'live' }> {
  return { kind: 'live', deviceId: s.deviceId, input: s.input, gainDb: s.gainDb };
}

/**
 * The remembered device in a fresh list: by id, else by name (browsers can hand out new ids, e.g. after the
 * site data is cleared). Returns the deviceId to use, or '' if it isn't connected.
 */
export function findRemembered(
  devices: ReadonlyArray<{ deviceId: string; label: string }>,
  s: Pick<LiveSettings, 'deviceId' | 'label'>,
): string {
  if (!s.deviceId && !s.label) return '';
  const byId = devices.find((d) => d.deviceId === s.deviceId && d.deviceId !== '');
  if (byId) return byId.deviceId;
  const byLabel = s.label ? devices.find((d) => d.label === s.label && d.deviceId !== '') : undefined;
  return byLabel?.deviceId ?? '';
}

export type Os = 'windows' | 'mac' | 'other';
export function detectOs(ua: string = globalThis.navigator?.userAgent ?? ''): Os {
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'other';
}

/** A problem with the live input, in plain words, and what to do next. */
export interface LiveProblem {
  /** Why it doesn't work. */
  text: string;
  /** What to do about it. */
  next: string;
}

/** Problems the app finds itself (not engine error codes). */
export type LiveAppProblem = 'lost' | 'no-device' | 'no-inputs';

const PERMISSION: Record<Os, LiveProblem> = {
  windows: {
    text: 'Windows blocked the microphone for desktop apps. (Windows treats every audio input as a microphone.)',
    next: "Open Settings → Privacy & security → Microphone, turn on 'Microphone access' and 'Let desktop apps access your microphone', then press Look again.",
  },
  mac: {
    text: 'macOS blocked audio input for FXCore Studio. (macOS treats every audio input as a microphone.)',
    next: 'Open System Settings → Privacy & Security → Microphone, turn on FXCore Studio, then quit and reopen the app.',
  },
  other: {
    text: 'This computer blocked audio input for the app. (Audio inputs count as microphones.)',
    next: 'Allow microphone access for FXCore Studio in your system settings, then press Look again.',
  },
};

/**
 * Every engine error code has a text (the Record type makes a new code a compile error until it gets one).
 * `detail` is the engine's own message, shown for 'unknown' only.
 */
export function liveErrorText(
  code: LiveInputErrorCode | LiveAppProblem,
  os: Os = detectOs(),
  detail = '',
): LiveProblem {
  const texts: Record<LiveInputErrorCode | LiveAppProblem, LiveProblem> = {
    'permission-denied': PERMISSION[os],
    'not-found': {
      text: "Your audio interface wasn't found.",
      next: 'Check that it is plugged in and switched on, then press Look again and pick it in the list.',
    },
    busy: {
      text: "Your audio interface is there, but it couldn't be started. Another app may be using it.",
      next: 'Close other apps that use sound (music players, video calls, recording software), or unplug the interface and plug it back in. Then press Look again.',
    },
    unsupported: {
      text: "This window can't use audio inputs at all.",
      next: 'Use the FXCore Studio desktop app (or a recent Chrome or Edge). Until then, pick a recording in "What goes in".',
    },
    unknown: {
      text: `The audio input couldn't be opened.${detail ? ` (${detail})` : ''}`,
      next: 'Unplug the interface, plug it back in, then press Look again and pick it.',
    },
    lost: {
      text: 'Your interface was disconnected.',
      next: 'Plug it in and pick it again (press Look again first).',
    },
    'no-device': {
      text: 'No audio interface is picked yet.',
      next: "Pick your interface in the list above. If it isn't there, plug it in and press Look again.",
    },
    'no-inputs': {
      text: 'No audio inputs were found on this computer.',
      next: 'Plug your interface in (straight into the computer, not a hub, if you can), then press Look again.',
    },
  };
  return texts[code];
}

/** Every engine error code, for tests (kept in step with `LiveInputErrorCode`). */
export const LIVE_ERROR_CODES: readonly LiveInputErrorCode[] = [
  'permission-denied',
  'not-found',
  'busy',
  'unsupported',
  'unknown',
];

/** "Delay: about N ms", from the engine's `latencyMs()`. */
export function latencyText(lat: { input: number | null; output: number | null } | null): {
  text: string;
  detail: string;
} {
  if (!lat || (lat.input === null && lat.output === null))
    return {
      text: 'Delay: unknown',
      detail: "This computer doesn't say how long sound takes to get through it.",
    };
  const total = Math.round((lat.input ?? 0) + (lat.output ?? 0));
  const part = (n: number | null) => (n === null ? 'unknown' : `${Math.round(n)} ms`);
  const detail = `Into the computer ${part(lat.input)}, back out ${part(lat.output)}.`;
  if (lat.input === null || lat.output === null)
    return {
      text: `Delay: about ${total} ms or more`,
      detail: `${detail} Part of the delay isn't reported.`,
    };
  return { text: `Delay: about ${total} ms`, detail };
}

/** Input meter scale: −60 dBFS at the left end, 0 dBFS at the right. */
export const METER_FLOOR_DB = -60;
/** The level to aim the loudest notes at: about −12 dBFS, leaving room before the chip's input is full. */
export const TARGET_LOW_DB = -15;
export const TARGET_HIGH_DB = -9;

/** Position of a dB level on the input meter, 0..1. */
export function meterPos(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB));
}

/** Where a level is relative to the target zone. */
export function levelZone(db: number): 'low' | 'good' | 'hot' {
  if (!(db >= TARGET_LOW_DB)) return 'low';
  return db <= TARGET_HIGH_DB ? 'good' : 'hot';
}

export const INPUT_LABELS: Record<'1' | '2' | 'stereo', string> = {
  '1': 'Input 1',
  '2': 'Input 2',
  stereo: 'Both (stereo)',
};

/** The short in-app guide (written for the app; the full guide is docs/LIVE-GUITAR.md in the project). */
export function liveHelpSteps(os: Os = detectOs()): string[] {
  const rate =
    os === 'mac'
      ? 'Open Audio MIDI Setup (Applications → Utilities), click your interface and set Format to 48,000 Hz. In System Settings → Sound → Output, choose your interface.'
      : os === 'windows'
        ? 'Open Settings → System → Sound. Under Output, choose your interface. Click its input and its output and set Format to 48000 Hz for both.'
        : "In your computer's sound settings, choose your interface as the output and set it to 48000 Hz.";
  return [
    "Plug the guitar into the interface's instrument input (often marked Inst or Hi-Z), and the interface into the computer.",
    'Put headphones on, plugged into the interface.',
    rate,
    'Pick your interface above, and the input your guitar is plugged into.',
    'Press ▶ Play my pedal and play as hard as you ever will. Turn the gain knob on the interface until the loudest notes reach the green zone. If the red light comes on, turn the interface down, then click the light to reset it.',
    'Hear your plain guitar on top of the effect? Turn off "direct monitoring" in the interface\'s own mixer.',
    'The simulator always lags a little behind your playing, because the sound goes through the computer. For tight timing, try the patch on the real pedal.',
  ];
}
