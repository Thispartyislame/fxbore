/**
 * Recent patches, kept on this computer only (localStorage). Each entry holds a copy of the project text as it
 * was when it was last saved or opened, so it reopens even in a browser, where the app can't read a file back
 * from its path. Nothing leaves the computer.
 */
export const RECENT_KEY = 'fxstudio.recentProjects';
export const RECENT_MAX = 6;
/** A copy bigger than this isn't kept (localStorage is small, usually ~5 MB for the whole app). */
export const RECENT_MAX_CHARS = 400_000;

export interface RecentProject {
  /** The program name inside the project ("Untitled pedal"). */
  name: string;
  /** The file it was saved as or opened from ("my-delay.fxstudio" or a full path), if known. */
  file?: string;
  /** When it was last saved or opened (ms since 1970). Also its id in the list. */
  at: number;
  /** The `.fxstudio` text. */
  text: string;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const isEntry = (v: unknown): v is RecentProject =>
  !!v &&
  typeof v === 'object' &&
  typeof (v as RecentProject).name === 'string' &&
  typeof (v as RecentProject).at === 'number' &&
  typeof (v as RecentProject).text === 'string';

export function listRecent(storage: Store | undefined = globalThis.localStorage): RecentProject[] {
  try {
    const raw = storage?.getItem(RECENT_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter(isEntry).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** The file's own name, without folders: "C:\\pedals\\a.fxstudio" -> "a.fxstudio". */
export function fileLabel(file: string): string {
  return file.split(/[\\/]/).pop() || file;
}

const hasFolder = (file: string) => /[\\/]/.test(file);

/**
 * Is `b` a newer copy of the same recent entry as `a`? Files with a folder (the desktop app's save dialog)
 * match by their full path, so two "delay.fxstudio" in different folders stay apart. A browser download has
 * only a name, and every new patch downloads as "Untitled-pedal.fxstudio", so downloads match only when the
 * text is the same too. Entries with no file (examples) match by program name.
 */
const sameAs = (a: RecentProject, b: RecentProject) => {
  if (a.file && b.file) {
    if (hasFolder(a.file) && hasFolder(b.file)) return a.file === b.file;
    return fileLabel(a.file) === fileLabel(b.file) && a.text === b.text;
  }
  return !a.file && !b.file && a.name === b.name;
};

function write(list: RecentProject[], storage: Store | undefined): void {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Storage full or blocked: the list just isn't remembered.
  }
}

/** Put `entry` first (replacing an older copy of the same file). Returns the new list. */
export function addRecent(
  entry: RecentProject,
  storage: Store | undefined = globalThis.localStorage,
): RecentProject[] {
  if (entry.text.length > RECENT_MAX_CHARS) return listRecent(storage);
  const list = [entry, ...listRecent(storage).filter((e) => !sameAs(e, entry))].slice(0, RECENT_MAX);
  write(list, storage);
  return list;
}

/** Forget one entry (by its `at`). Returns the new list. */
export function removeRecent(
  at: number,
  storage: Store | undefined = globalThis.localStorage,
): RecentProject[] {
  const list = listRecent(storage).filter((e) => e.at !== at);
  write(list, storage);
  return list;
}
