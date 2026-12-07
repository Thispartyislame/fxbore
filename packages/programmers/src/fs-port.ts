/**
 * Platform file-system access for mass-storage backends. Injected so backends are testable with an in-memory
 * fake (`MemoryFileSystem`) and backed in the app by Tauri commands (`createTauriFileSystemPort`).
 */

export interface VolumeInfo {
  /** Mount point / drive root, e.g. "/media/steve/SANDBOX-FX" or "E:\\". */
  path: string;
  /** File-system volume label, if the OS reports one. */
  label?: string;
}

export interface FileSystemPort {
  /** Mounted removable volumes. Implementations may also return fixed volumes; backends filter. */
  listVolumes(): Promise<VolumeInfo[]>;
  readText(path: string): Promise<string>;
  /** Write via temp file + fsync + rename, so a half-written program is never left on the drive. */
  writeFileAtomic(path: string, contents: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Names of the files in a volume's top folder. */
  listDir(path: string): Promise<string[]>;
  /** Remove a file; resolves false if it was already gone. */
  removeFile(path: string): Promise<boolean>;
}

/** Join a volume root and a file name using the root's separator style (Windows or POSIX). */
export function joinPath(root: string, name: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return root.endsWith(sep) ? root + name : root + sep + name;
}

/** Signature of Tauri's `invoke` (from `@tauri-apps/api/core`), injected to avoid a hard dependency. */
export type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * `FileSystemPort` backed by the commands in `apps/desktop/src-tauri/src/lib.rs`. The Rust side only lets
 * `writeFileAtomic` and `removeFile` touch Sandbox program files (`output.hex`, `0.hex`..`F.hex`) in a
 * removable drive's top folder; `MemoryFileSystem` enforces the same rule so tests catch a mismatch.
 */
export function createTauriFileSystemPort(invoke: InvokeFn): FileSystemPort {
  return {
    listVolumes: () => invoke<VolumeInfo[]>('list_volumes'),
    readText: (path) => invoke<string>('read_text_file', { path }),
    writeFileAtomic: (path, contents) => invoke<void>('write_file_atomic', { path, contents }),
    exists: (path) => invoke<boolean>('path_exists', { path }),
    listDir: (path) => invoke<string[]>('list_dir', { path }),
    removeFile: (path) => invoke<boolean>('remove_program_file', { path }),
  };
}

/** Port used when no platform is available (plain browser, tests): no volumes, every access fails. */
export const NULL_FILE_SYSTEM: FileSystemPort = {
  listVolumes: async () => [],
  readText: async (path) => {
    throw new Error(`No file system available (reading ${path})`);
  },
  writeFileAtomic: async (path) => {
    throw new Error(`No file system available (writing ${path})`);
  },
  exists: async () => false,
  listDir: async (path) => {
    throw new Error(`No file system available (listing ${path})`);
  },
  removeFile: async (path) => {
    throw new Error(`No file system available (removing ${path})`);
  },
};

/**
 * Picks the Tauri-backed port when running inside the desktop shell, otherwise `NULL_FILE_SYSTEM`.
 * Resolved on every call so module load order doesn't matter.
 */
export function createDefaultFileSystemPort(): FileSystemPort {
  const resolve = (): FileSystemPort => {
    const internals = (globalThis as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }).__TAURI_INTERNALS__;
    return internals?.invoke ? createTauriFileSystemPort(internals.invoke) : NULL_FILE_SYSTEM;
  };
  return {
    listVolumes: () => resolve().listVolumes(),
    readText: (p) => resolve().readText(p),
    writeFileAtomic: (p, c) => resolve().writeFileAtomic(p, c),
    exists: (p) => resolve().exists(p),
    listDir: (p) => resolve().listDir(p),
    removeFile: (p) => resolve().removeFile(p),
  };
}

/**
 * In-memory `FileSystemPort` for tests and for the browser-only dev build. Paths are matched
 * case-insensitively, like FAT, which is what the Sandbox's CIRCUITPY drive uses.
 */
export class MemoryFileSystem implements FileSystemPort {
  readonly volumes: VolumeInfo[] = [];
  /** Keyed by lower-cased path; value keeps the name as written. */
  private readonly files = new Map<string, { path: string; contents: string }>();
  /** Every completed write, in order, for assertions. */
  readonly writes: { path: string; contents: string }[] = [];
  /** Every completed removal, in order. */
  readonly removals: string[] = [];
  /** When set, the next write throws this error (simulates an unplugged drive). */
  failNextWrite: Error | null = null;
  /** When set, the next removal throws this error. */
  failNextRemove: Error | null = null;

  addVolume(volume: VolumeInfo, files: Record<string, string> = {}): this {
    this.volumes.push(volume);
    for (const [name, contents] of Object.entries(files)) this.set(joinPath(volume.path, name), contents);
    return this;
  }

  set(path: string, contents: string): void {
    this.files.set(path.toLowerCase(), { path, contents });
  }

  get(path: string): string | undefined {
    return this.files.get(path.toLowerCase())?.contents;
  }

  /** Stored file name (with original case) for a path, if present. */
  storedName(path: string): string | undefined {
    return this.files.get(path.toLowerCase())?.path;
  }

  async listVolumes(): Promise<VolumeInfo[]> {
    return this.volumes.map((v) => ({ ...v }));
  }

  async readText(path: string): Promise<string> {
    const f = this.files.get(path.toLowerCase());
    if (!f) throw new Error(`ENOENT: ${path}`);
    return f.contents;
  }

  async writeFileAtomic(path: string, contents: string): Promise<void> {
    this.checkProgramPath(path);
    if (this.failNextWrite) {
      const e = this.failNextWrite;
      this.failNextWrite = null;
      throw e;
    }
    // FAT keeps the original name's case when overwriting an existing entry; mimic a fresh write instead,
    // which is what our temp-file + rename does.
    this.set(path, contents);
    this.writes.push({ path, contents });
  }

  async exists(path: string): Promise<boolean> {
    const key = path.toLowerCase();
    return this.files.has(key) || this.volumes.some((v) => v.path.toLowerCase() === key);
  }

  async listDir(path: string): Promise<string[]> {
    const vol = this.volumes.find((v) => v.path.toLowerCase() === path.toLowerCase());
    if (!vol) throw new Error(`${path} is not the top folder of a removable drive`);
    const prefix = joinPath(vol.path, '').toLowerCase();
    return [...this.files.values()]
      .filter((f) => f.path.toLowerCase().startsWith(prefix))
      .map((f) => f.path.slice(prefix.length))
      .filter((name) => name !== '' && !/[\\/]/.test(name))
      .sort();
  }

  async removeFile(path: string): Promise<boolean> {
    this.checkProgramPath(path);
    if (this.failNextRemove) {
      const e = this.failNextRemove;
      this.failNextRemove = null;
      throw e;
    }
    const existed = this.files.delete(path.toLowerCase());
    if (existed) this.removals.push(path);
    return existed;
  }

  /** Same rule as the Rust commands (`fsops::check_sandbox_program_path`). */
  private checkProgramPath(path: string): void {
    const vol = this.volumes.find((v) => {
      const prefix = joinPath(v.path, '').toLowerCase();
      return path.toLowerCase().startsWith(prefix);
    });
    const name = vol ? path.slice(joinPath(vol.path, '').length) : '';
    if (!vol || name.includes('/') || name.includes('\\') || name === '..') {
      throw new Error(`${path}: not in the top folder of a removable drive`);
    }
    if (!isSandboxProgramName(name)) {
      throw new Error(`${path}: only output.hex and 0.hex..F.hex may be written or removed on a pedal drive`);
    }
  }
}

/**
 * The files the Sandbox firmware acts on: `output.hex` (exact case) and `0.hex`..`F.hex` (any case).
 * Source: Sandbox-FXCore firmware/disk-hid/src/code.py v4.6, `find_valid_hex_files()`. Mirrors
 * `fsops::is_sandbox_program_name` in Rust.
 */
export function isSandboxProgramName(name: string): boolean {
  return name === 'output.hex' || /^[0-9A-Fa-f]\.[hH][eE][xX]$/.test(name);
}
