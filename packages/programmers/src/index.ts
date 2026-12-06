import type { ProgrammerBackend } from '@fxstudio/contracts';
import { toolchain } from '@fxstudio/fxcore-core';
import { createDefaultFileSystemPort, type FileSystemPort } from './fs-port.ts';
import { SandboxMscBackend, type HexSerializer } from './sandbox-msc.ts';

export * from './errors.ts';
export * from './fs-port.ts';
export * from './intel-hex.ts';
export * from './sandbox-names.ts';
export * from './sandbox-guide.ts';
export * from './sandbox-msc.ts';
export * from './bank.ts';
export * from './save-file.ts';

export interface BackendDeps {
  fs?: FileSystemPort;
  /** Defaults to A1's `toolchain.toHex` (byte-identical with the official assembler on the golden set). */
  hexSerializer?: HexSerializer;
}

/** All backends, in priority order (brief §4.5). FT260/HID and the toolchain shim come later. */
export function createBackends(deps: BackendDeps = {}): ProgrammerBackend[] {
  return [createSandboxBackend(deps)];
}

/** The Sandbox backend with its full API (audition, stop, startFlash/finishFlash, driveState). */
export function createSandboxBackend(deps: BackendDeps = {}): SandboxMscBackend {
  return new SandboxMscBackend({
    fs: deps.fs ?? createDefaultFileSystemPort(),
    hexSerializer: deps.hexSerializer ?? ((img) => toolchain.toHex(img)),
  });
}

/** Default backends: file access goes through Tauri in the desktop shell (none in a plain browser). */
export const BACKENDS: ProgrammerBackend[] = createBackends();
