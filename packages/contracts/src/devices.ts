import type { Slot } from './common.ts';
import type { ProgramImage } from './image.ts';

export interface DeviceInfo {
  id: string;
  backendId: string;
  label: string;
  /** Mount path for mass-storage devices; HID path for bridges. */
  path?: string;
  serial?: string;
}

/** Brief §4.5. Never called without an explicit user action. */
export interface ProgrammerBackend {
  id: string;
  label: string;
  /** Plain-language caveats shown next to the device picker (e.g. "changes take effect after a power cycle"). */
  notes?: readonly string[];
  detect(): Promise<DeviceInfo[]>;
  capabilities: { runFromRam: boolean; writeSlot: boolean; readBack: boolean; eraseSlot: boolean };
  runFromRam?(device: DeviceInfo, img: ProgramImage): Promise<void>;
  /** Stop a RAM-run program and return to normal operation, where supported. */
  stopRam?(device: DeviceInfo): Promise<void>;
  writeSlot(
    device: DeviceInfo,
    slot: Slot,
    img: ProgramImage,
    onProgress: (p: number) => void,
  ): Promise<void>;
  readBack?(device: DeviceInfo, slot: Slot): Promise<ProgramImage>;
  eraseSlot?(device: DeviceInfo, slot: Slot): Promise<void>;
}
