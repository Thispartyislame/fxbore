import type { Slot } from '@fxstudio/contracts';

/*
 * File names the Sandbox firmware looks for on its USB drive.
 *
 * Source: Sandbox-FXCore firmware/readme-firmware.txt and firmware/readme-rp2040.md ("output.hex" runs from
 * RAM; "0.hex" - "F.hex" program flash locations 0x0 - 0xF), and firmware/disk-hid/src/code.py v4.6
 * (`valid_names = [f"{i:X}.hex" ...]`, compared case-insensitively; `filename == "output.hex"`, compared
 * case-SENSITIVELY).
 *
 * Sandbox-FXCore README.md spells them "0.HEX" and "OUTPUT.HEX". Because the v4.6 firmware matches the RAM
 * file by exact lower-case name, we always write lower-case "output.hex". UNVERIFIED on hardware: whether a
 * host-written "OUTPUT.HEX" (stored as an upper-case FAT short name) would be ignored by the firmware.
 */
export const RAM_FILE_NAME = 'output.hex';

/** "0.hex" .. "F.hex": upper-case hex digit, lower-case extension, as the firmware's `valid_names`. */
export function slotFileName(slot: Slot): string {
  return `${slot.toString(16).toUpperCase()}.hex`;
}

export function isSlot(n: unknown): n is Slot {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 15;
}
