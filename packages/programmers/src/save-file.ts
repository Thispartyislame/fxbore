import type { InvokeFn } from './fs-port.ts';

/**
 * Native "Save as…" for user files (project, `.fxc`, `.hex`), backed by the `save_text_file` /
 * `save_bytes_file` commands in `apps/desktop/src-tauri/src/lib.rs`. The OS save dialog picks the path; the
 * page never names one. Outside the desktop shell `createDefaultSaveFile` returns `null`, and the UI keeps
 * its browser download.
 */
export interface SaveFileRequest {
  /** Pre-filled name, e.g. the program name. Made file-system safe and given `.extension` by the shell. */
  suggestedName: string;
  /** Without the dot: 'fxstudio', 'fxc', 'hex'. 1–16 letters or digits. */
  extension: string;
  /** Label of the file-type filter in the dialog, e.g. 'FXCore Studio project'. */
  filterName: string;
  /** Dialog title. */
  title?: string;
}

/** Resolves the saved path, or `null` if the user cancelled. Rejects with the OS error text if writing failed. */
export interface SaveFile {
  text(req: SaveFileRequest, contents: string): Promise<string | null>;
  bytes(req: SaveFileRequest, contents: Uint8Array): Promise<string | null>;
}

export function createTauriSaveFile(invoke: InvokeFn): SaveFile {
  const args = (req: SaveFileRequest) => ({
    suggestedName: req.suggestedName,
    extension: req.extension,
    filterName: req.filterName,
    title: req.title ?? null,
  });
  return {
    text: (req, contents) => invoke<string | null>('save_text_file', { ...args(req), contents }),
    // Tauri serialises arguments as JSON, where a Uint8Array would become an object; Vec<u8> needs an array.
    bytes: (req, contents) =>
      invoke<string | null>('save_bytes_file', { ...args(req), contents: Array.from(contents) }),
  };
}

/** The native save dialog inside the desktop shell, or `null` in a plain browser. */
export function createDefaultSaveFile(): SaveFile | null {
  const internals = (globalThis as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }).__TAURI_INTERNALS__;
  return internals?.invoke ? createTauriSaveFile(internals.invoke) : null;
}

/** Filters for the files the app saves. */
export const SAVE_KINDS = {
  project: { extension: 'fxstudio', filterName: 'FXCore Studio project', title: 'Save project' },
  fxc: { extension: 'fxc', filterName: 'FXCore assembly', title: 'Export assembly (.fxc)' },
  hex: { extension: 'hex', filterName: 'FXCore program (Intel HEX)', title: 'Export program (.hex)' },
} as const satisfies Record<string, Omit<SaveFileRequest, 'suggestedName'>>;
