/**
 * Turning a `PlayerPayload` into the file (ADR-027): A4's `renderPlayerHtml`, then the app's usual save.
 * Kept apart from the pure payload builder (playerPayload.ts) so tests of the builder don't load the player.
 */
import type { PlayerPayload } from '@fxstudio/contracts';
import { renderPlayerHtml } from '@fxstudio/player';
import { saveNotice, saveUserFile, type SaveOutcome } from './saveFile.ts';
import { playerFileBase } from './playerPayload.ts';

type Renderer = (p: PlayerPayload) => string;

let renderer: Renderer = renderPlayerHtml;
let last: PlayerPayload | null = null;

/** Dev/test hook: replace the page renderer (null = A4's real `renderPlayerHtml`). */
export function setPlayerRenderer(r: Renderer | null): void {
  renderer = r ?? renderPlayerHtml;
}

/** Dev/test hook: render with whatever renderer is in use (throws what it throws). */
export function renderPlayer(p: PlayerPayload): string {
  return renderer(p);
}

/** Dev/test hook: the payload of the last "Save player file…", whether or not saving worked. */
export function lastPlayerPayload(): PlayerPayload | null {
  return last;
}

export type SendResult =
  | { ok: true; outcome: SaveOutcome }
  | { ok: false; notice: { severity: 'error'; message: string; detail?: string } };

export const SAVED_MESSAGE = 'Saved. Send this file to your client: it opens in Chrome or Edge, no install.';

/** Render and save the player. Never throws. */
export async function savePlayerFile(p: PlayerPayload): Promise<SendResult> {
  last = p;
  let html: string;
  try {
    html = renderer(p);
  } catch (e) {
    // A4's PlayerPayloadError carries a plain-words reason; anything else is the app's own bug.
    if (e instanceof Error && e.name === 'PlayerPayloadError')
      return {
        ok: false,
        notice: { severity: 'error', message: `The test player file couldn't be made: ${e.message}` },
      };
    return {
      ok: false,
      notice: {
        severity: 'error',
        message:
          "The test player file couldn't be made. This is a bug in the app, not your patch. Your work is safe.",
        detail: e instanceof Error ? e.message : String(e),
      },
    };
  }
  return { ok: true, outcome: await saveUserFile('player', playerFileBase(p.title), html) };
}

/** What to tell the user after `savePlayerFile` (null: say nothing, e.g. they cancelled). */
export function sendNotice(
  r: SendResult,
): { severity: 'info' | 'error'; message: string; detail?: string } | null {
  if (!r.ok) return r.notice;
  const o = r.outcome;
  if (o.how === 'native') return { severity: 'info', message: SAVED_MESSAGE, detail: `Saved to ${o.path}` };
  if (o.how === 'download') return { severity: 'info', message: SAVED_MESSAGE };
  return saveNotice(o);
}
