/**
 * Client test player (ADR-027): a single self-contained .html file the user sends to a client. It holds the
 * assembled program and plays it on the emulator with a virtual pedal (6 pots, 5 switches, tap, footswitch,
 * 2 LEDs), built-in sounds, the client's own audio file and live guitar. It holds no graph and no assembly
 * source: only the program image, as Intel HEX (the same bytes as a .hex export).
 *
 * The desktop app builds a `PlayerPayload`; `renderPlayerHtml(payload)` (packages/player, A4) returns the file.
 */
import type { ControlState } from './audio.ts';

export const PLAYER_PAYLOAD_VERSION = 1;

/** What one control does, in plain words, shown beside it ("Phaser speed"). */
export interface PlayerControlLabel {
  /** 'pot' 0..5, 'switch' 0..4, 'tap', or 'footswitch' (the enable/bypass input). */
  control: { kind: 'pot' | 'switch'; index: number } | { kind: 'tap' } | { kind: 'footswitch' };
  label: string;
}

export interface PlayerPayload {
  playerVersion: typeof PLAYER_PAYLOAD_VERSION;
  /** Patch name, shown as the page title and heading. */
  title: string;
  /** Free text from the user to the client ("listen for…"). Plain text, never HTML. May be empty. */
  notes: string;
  /** ISO-8601 time of export. */
  exportedAt: string;
  /** The rate the program was built for; the player's AudioContext runs at it. */
  sampleRate: number;
  /** The assembled program, Intel HEX text as `toolchain.toHex` writes it (read back with `fromHex`). */
  programHex: string;
  /** Lowercase hex SHA-256 of the image (`ProgramImage.digest`), shown small so a report names the build. */
  digest: string;
  /** Where the controls start: the user's current pot/switch/footswitch settings (tap false). */
  initialControls: ControlState;
  /** Labels for the controls the patch uses. Controls without one are shown as unused. */
  controls: PlayerControlLabel[];
  /** Does the program drive the user outputs (LEDs)? If false the player hides the lights. */
  usesLeds: boolean;
  /**
   * Switches (0-based) that a Switch block in toggle mode reads (ADR-029): the program flips its state on each
   * press, so the player shows a press button that is down only while held, not an on/off latch. Absent in
   * files made before contracts 0.11.0: every switch latches.
   */
  pressSwitches?: number[];
}
