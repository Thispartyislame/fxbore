import type { DeviceInfo, ProgramImage, ProgrammerBackend, Slot } from '@fxstudio/contracts';
import { ProgrammerError } from './errors.ts';
import { joinPath, type FileSystemPort, type VolumeInfo } from './fs-port.ts';
import { validateIntelHex } from './intel-hex.ts';
import { RAM_FILE_NAME, isSlot, slotFileName } from './sandbox-names.ts';

/**
 * Sandbox pedal backend: an RP2040 running CircuitPython shows up as a USB drive; the firmware programs the
 * FXCore from hex files it finds on that drive.
 *
 * IMPORTANT (STATUS.md Q9): the current firmware (v4.1+) reads hex files ONLY AT BOOT.
 * Source: Sandbox-FXCore firmware/readme-rp2040.md and firmware/readme-firmware.txt ("Hex files are read once,
 * during startup. Adding one to the CIRCUITPY drive takes effect at the next reset, and deleting `output.hex`
 * does not stop a program that is already running"). So after any write the user must reset / re-plug the
 * pedal. Sandbox-FXCore README.md describes older behaviour (copy = immediate, empty OUTPUT.HEX = stop); we
 * treat that as superseded. Which firmware Steve's pedals run is UNVERIFIED.
 *
 * Writing `N.hex` makes the firmware flash slot N at every boot while the file stays on the drive
 * (UNVERIFIED whether the firmware deletes or keeps it afterwards; the READMEs don't say).
 *
 * This backend never talks I2C; the firmware does. No I2C facts are encoded here.
 */

export const SANDBOX_MSC_ID = 'sandbox-msc';

/** Turns an assembled image into Intel HEX text. Provided by A1 (`toolchain.toHex`). */
export type HexSerializer = (img: ProgramImage) => string;

export interface SandboxMscOptions {
  fs: FileSystemPort;
  /** A1's `toolchain.toHex`. Until it is injected, `writeSlot`/`runFromRam` fail with a clear message. */
  hexSerializer?: HexSerializer;
  /** List CircuitPython drives that can't be confirmed as a Sandbox (default true; the user still picks). */
  includeUnconfirmed?: boolean;
}

/*
 * Detection heuristic (UNVERIFIED on real hardware):
 *  - "confirmed": the drive root holds `hardware_id.json` with `"device_type": "FXCore Sandbox"`.
 *    Source: Sandbox-FXCore firmware/disk-hid/src/hardware_id.json (also production-prog/).
 *  - "likely": volume label SANDBOX-FX or SANDBOX, and `code.py` present.
 *    Source: firmware/disk-hid/src/boot.py sets the label "SANDBOX-FX"; README.md says "CIRCUITPY or SANDBOX".
 *  - "possible": label CIRCUITPY with `code.py` and `boot.py` (any CircuitPython board looks like this).
 * The serial number in hardware_id.json is a fixed string shared by every unit, so it is not used as a serial.
 */
export type SandboxConfidence = 'confirmed' | 'likely' | 'possible';

const SANDBOX_LABELS = new Set(['SANDBOX-FX', 'SANDBOX']);
const CIRCUITPY_LABEL = 'CIRCUITPY';
const MARKER_FILE = 'hardware_id.json';
const MARKER_DEVICE_TYPE = 'FXCore Sandbox';

export interface SandboxDeviceInfo extends DeviceInfo {
  confidence: SandboxConfidence;
}

function volumeLabel(v: VolumeInfo): string {
  if (v.label) return v.label.toUpperCase();
  const parts = v.path.split(/[\\/]/).filter((p) => p !== '' && !p.endsWith(':'));
  return (parts[parts.length - 1] ?? '').toUpperCase();
}

export class SandboxMscBackend implements ProgrammerBackend {
  readonly id = SANDBOX_MSC_ID;
  readonly label = 'Sandbox pedal (USB drive)';
  readonly capabilities = { runFromRam: true, writeSlot: true, readBack: false, eraseSlot: false } as const;
  /** User-facing caveats; show next to the Audition / Flash buttons. (Not yet in the contract; see report.) */
  readonly notes: readonly string[] = [
    'After the file is copied, press the reset button on the Sandbox or unplug it and plug it back in. ' +
      'The pedal only looks for new programs when it starts up.',
    'Audition (run from RAM) does not stop when you remove the file. Reset the pedal without the file, or ' +
      'flash a slot, to go back to the stored programs.',
    'The pedal cannot send programs back, so the app cannot check what is stored in each slot.',
    // Source: docs/FXCORE_FACTS.md (FXCore_DS_V1 p.5: FLASH endurance ~10,000 erase/write cycles).
    'Use Audition while you experiment. Each flash wears the chip a little (about 10,000 writes in its life), ' +
      'and a slot file left on the drive may be flashed again every time the pedal starts. Remove slot ' +
      'files once the program is stored.',
  ];

  private readonly fs: FileSystemPort;
  private readonly hexSerializer: HexSerializer | undefined;
  private readonly includeUnconfirmed: boolean;

  constructor(opts: SandboxMscOptions) {
    this.fs = opts.fs;
    this.hexSerializer = opts.hexSerializer;
    this.includeUnconfirmed = opts.includeUnconfirmed ?? true;
  }

  async detect(): Promise<SandboxDeviceInfo[]> {
    const found: SandboxDeviceInfo[] = [];
    const volumes = [...(await this.fs.listVolumes())].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    for (const v of volumes) {
      const confidence = await this.classify(v);
      if (!confidence) continue;
      if (confidence === 'possible' && !this.includeUnconfirmed) continue;
      const name = v.label ?? v.path;
      const label =
        confidence === 'possible'
          ? `CircuitPython drive ${name} (might not be a Sandbox)`
          : `Sandbox pedal (${name})`;
      found.push({
        id: `${SANDBOX_MSC_ID}:${v.path}`,
        backendId: SANDBOX_MSC_ID,
        label,
        path: v.path,
        confidence,
      });
    }
    return found;
  }

  private async classify(v: VolumeInfo): Promise<SandboxConfidence | null> {
    const at = (name: string) => joinPath(v.path, name);
    const exists = (name: string) => this.fs.exists(at(name)).catch(() => false);
    if (await exists(MARKER_FILE)) {
      try {
        const parsed: unknown = JSON.parse(await this.fs.readText(at(MARKER_FILE)));
        if ((parsed as { device_type?: unknown } | null)?.device_type === MARKER_DEVICE_TYPE)
          return 'confirmed';
      } catch {
        // unreadable / not JSON: fall through to the weaker checks
      }
    }
    const label = volumeLabel(v);
    if (SANDBOX_LABELS.has(label) && (await exists('code.py'))) return 'likely';
    if (label === CIRCUITPY_LABEL && (await exists('code.py')) && (await exists('boot.py')))
      return 'possible';
    return null;
  }

  async writeSlot(
    device: DeviceInfo,
    slot: Slot,
    img: ProgramImage,
    onProgress: (p: number) => void,
  ): Promise<void> {
    await this.writeRawHex(device, slot, this.serialize(img), onProgress);
  }

  async runFromRam(device: DeviceInfo, img: ProgramImage): Promise<void> {
    await this.writeRawHex(device, 'ram', this.serialize(img));
  }

  /**
   * Write already-serialised Intel HEX to a slot file or to `output.hex`. The text is validated first; a
   * malformed file is never written. Used for the M0 "known-good .hex to OUTPUT.HEX" milestone and for bank
   * export to a drive.
   */
  async writeRawHex(
    device: DeviceInfo,
    target: Slot | 'ram',
    hexText: string,
    onProgress: (p: number) => void = () => {},
  ): Promise<{ path: string }> {
    if (target !== 'ram' && !isSlot(target)) {
      throw ProgrammerError.of('PROG_BAD_SLOT', 'That program slot does not exist.', `Slot must be 0..15.`);
    }
    const check = validateIntelHex(hexText);
    if (!check.ok) throw new ProgrammerError(check.diagnostics);
    const root = await this.requireDevice(device);
    const path = joinPath(root, target === 'ram' ? RAM_FILE_NAME : slotFileName(target));
    onProgress(0);
    try {
      // Written byte-for-byte as given: the serializer's output is meant to match official FXCore Asm exactly.
      await this.fs.writeFileAtomic(path, hexText);
    } catch (e) {
      throw ProgrammerError.of(
        'PROG_WRITE_FAILED',
        "Couldn't copy the program to the pedal. Check it is still plugged in and try again.",
        `Writing ${path} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    onProgress(1);
    return { path };
  }

  private serialize(img: ProgramImage): string {
    if (!this.hexSerializer) {
      throw ProgrammerError.of(
        'PROG_NO_HEX_SERIALIZER',
        "This version of the app can't turn the patch into a program file yet.",
        'SandboxMscBackend was created without a hexSerializer (toolchain.toHex from @fxstudio/fxcore-core).',
      );
    }
    return this.hexSerializer(img);
  }

  private async requireDevice(device: DeviceInfo): Promise<string> {
    if (device.backendId !== SANDBOX_MSC_ID || !device.path) {
      throw ProgrammerError.of(
        'PROG_WRONG_DEVICE',
        'That device is not a Sandbox drive.',
        `Device ${device.id} belongs to backend ${device.backendId}.`,
      );
    }
    if (!(await this.fs.exists(device.path).catch(() => false))) {
      throw ProgrammerError.of(
        'PROG_DEVICE_GONE',
        "The pedal's drive isn't there any more. Plug it back in and pick it again.",
        `${device.path} does not exist.`,
      );
    }
    return device.path;
  }
}
