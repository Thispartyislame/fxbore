import type { ProgrammerBackend } from '@fxstudio/contracts';
import { createDefaultFileSystemPort, type FileSystemPort } from './fs-port.ts';
import { SandboxMscBackend, type HexSerializer } from './sandbox-msc.ts';

export * from './errors.ts';
export * from './fs-port.ts';
export * from './intel-hex.ts';
export * from './sandbox-names.ts';
export * from './sandbox-msc.ts';
export * from './bank.ts';

export interface BackendDeps {
  fs?: FileSystemPort;
  hexSerializer?: HexSerializer;
}

/** All backends, in priority order (brief §4.5). FT260/HID and the toolchain shim come later. */
export function createBackends(deps: BackendDeps = {}): ProgrammerBackend[] {
  return [
    new SandboxMscBackend({
      fs: deps.fs ?? createDefaultFileSystemPort(),
      ...(deps.hexSerializer ? { hexSerializer: deps.hexSerializer } : {}),
    }),
  ];
}

/**
 * Default backends: file access goes through Tauri when running in the desktop shell (none in a plain
 * browser). No hex serializer yet, so only `SandboxMscBackend.writeRawHex` works until A1's `toHex` is wired in
 * via `createBackends({ hexSerializer: toolchain.toHex })`.
 */
export const BACKENDS: ProgrammerBackend[] = createBackends();
