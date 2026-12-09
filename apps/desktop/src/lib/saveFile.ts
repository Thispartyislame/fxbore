/**
 * Saving the files the user asks for (project, `.fxc`, `.hex`, the client test player). In the desktop app the OS "Save as…" dialog
 * picks the place (A4's `save_text_file` command); in a plain browser, or if the desktop shell has no save
 * dialog, the file is downloaded as before.
 */
import { createDefaultSaveFile, SAVE_KINDS, type SaveFile } from '../services.ts';
import { downloadText, safeBaseName } from './download.ts';

/**
 * What the app saves. `player` is the client test player (ADR-027): its name is already file-system safe
 * (`playerFileBase`, spaces kept), so it isn't squashed to dashes like the others.
 */
const KINDS = {
  ...SAVE_KINDS,
  player: { extension: 'html', filterName: 'Test player (web page)', title: 'Save the test player' },
} as const;

export type SaveKind = keyof typeof KINDS;

export type SaveOutcome =
  /** Written through the native dialog, at `path`. */
  | { how: 'native'; path: string }
  /** The user closed the native dialog without saving. Nothing was written. */
  | { how: 'cancelled' }
  /** No native dialog here: handed to the browser as a download. */
  | { how: 'download'; fileName: string }
  /** The native dialog was used but writing failed (`message` is the OS's own words). */
  | { how: 'failed'; message: string };

const MIME: Record<SaveKind, string> = {
  project: 'application/json',
  fxc: 'text/plain',
  hex: 'text/plain',
  player: 'text/html',
};

/**
 * Save `text` as a `kind` file named after `name`. `saver` defaults to the desktop shell's save dialog (null in
 * a browser); `download` defaults to the browser download. Never throws.
 */
export async function saveUserFile(
  kind: SaveKind,
  name: string,
  text: string,
  saver: SaveFile | null = createDefaultSaveFile(),
  download: (fileName: string, text: string, mime: string) => void = downloadText,
): Promise<SaveOutcome> {
  const base = kind === 'player' ? name : safeBaseName(name);
  const k = KINDS[kind];
  if (!saver) {
    const fileName = `${base}.${k.extension}`;
    download(fileName, text, MIME[kind]);
    return { how: 'download', fileName };
  }
  try {
    const path = await saver.text(
      { suggestedName: base, extension: k.extension, filterName: k.filterName, title: k.title },
      text,
    );
    return path === null ? { how: 'cancelled' } : { how: 'native', path };
  } catch (e) {
    return { how: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
}

/** What to tell the user after a save (null: say nothing, e.g. they cancelled or the browser shows it). */
export function saveNotice(
  o: SaveOutcome,
): { severity: 'info' | 'error'; message: string; detail?: string } | null {
  if (o.how === 'native') return { severity: 'info', message: `Saved to ${o.path}` };
  if (o.how === 'failed')
    return {
      severity: 'error',
      message:
        "The file couldn't be saved there. Try another folder, or check the disk isn't full or read-only.",
      detail: o.message,
    };
  return null;
}
