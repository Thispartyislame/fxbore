/**
 * The client test player (ADR-027): `renderPlayerHtml(payload)` returns one self-contained .html file that
 * plays the payload's program on the emulator with a virtual pedal. Built by A4; this is the contract stub.
 */
import type { PlayerPayload } from '@fxstudio/contracts';

export function renderPlayerHtml(payload: PlayerPayload): string {
  void payload;
  throw new Error('The client test player is not built yet (ADR-027, A4).');
}
