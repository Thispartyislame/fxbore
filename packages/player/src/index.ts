/**
 * The client test player (ADR-027): `renderPlayerHtml(payload)` returns one self-contained .html file that
 * plays the payload's program on the emulator with a virtual pedal. The page itself is prebuilt
 * (scripts/build-template.mjs -> src/template.generated.ts); this module only puts the payload into it.
 */
import { PLAYER_PAYLOAD_VERSION, type PlayerPayload } from '@fxstudio/contracts';
import { hexToImage } from '@fxstudio/fxcore-core';
import { PLAYER_TEMPLATE } from './template.generated.ts';

export { PLAYER_TEMPLATE_INPUTS } from './template.generated.ts';

const [HEAD, AFTER_TITLE] = splitOnce(PLAYER_TEMPLATE, '%%TITLE%%');
const [MIDDLE, TAIL] = splitOnce(AFTER_TITLE, '%%PAYLOAD%%');

function splitOnce(s: string, slot: string): [string, string] {
  const parts = s.split(slot);
  if (parts.length !== 2) throw new Error(`The player template must hold ${slot} exactly once.`);
  return [parts[0]!, parts[1]!];
}

/**
 * JSON for a `<script type="application/json">` element. `<`, `>` and `&` become \u escapes, so the text can
 * never close the element (`</script>`) or open an HTML comment (`<!--`); U+2028/U+2029 are escaped too.
 * `JSON.parse` of the element's text gives back exactly `value`.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Text for an HTML element such as <title>: the five characters that matter in HTML become entities. */
export function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Why a payload can't be turned into a player, in plain words. */
export class PlayerPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlayerPayloadError';
  }
}

function check(payload: PlayerPayload): void {
  if (payload.playerVersion !== PLAYER_PAYLOAD_VERSION)
    throw new PlayerPayloadError(
      `This player understands payload version ${PLAYER_PAYLOAD_VERSION}, not ${String(payload.playerVersion)}.`,
    );
  if (!(Number.isFinite(payload.sampleRate) && payload.sampleRate >= 8000 && payload.sampleRate <= 192000))
    throw new PlayerPayloadError(`The sample rate ${payload.sampleRate} is outside 8000..192000 Hz.`);
  const c = payload.initialControls;
  if (!c || c.pots?.length !== 6 || c.switches?.length !== 5)
    throw new PlayerPayloadError('The starting controls need 6 pots and 5 switches.');
  let digest: string;
  try {
    digest = hexToImage(payload.programHex).digest;
  } catch (e) {
    throw new PlayerPayloadError(
      `The program is not a valid FXCore .hex file (${e instanceof Error ? e.message : String(e)}).`,
    );
  }
  if (digest !== payload.digest)
    throw new PlayerPayloadError(
      `The program's fingerprint (${digest.slice(0, 12)}…) does not match the payload's digest (${String(payload.digest).slice(0, 12)}…).`,
    );
}

/**
 * The whole player page for `payload`, as one HTML string (UTF-8 when saved). Throws `PlayerPayloadError` if
 * the payload can't play (wrong version, bad sample rate or controls, unreadable hex, digest mismatch).
 */
export function renderPlayerHtml(payload: PlayerPayload): string {
  check(payload);
  const title = payload.title.trim() || 'FXCore patch';
  // Plain concatenation around the template's fixed slots: nothing in the payload is ever read as a slot.
  return [HEAD, escapeHtmlText(title), MIDDLE, jsonForScript(payload), TAIL].join('');
}
