import type { DeviceInfo, ProgramImage, ProgrammerBackend, Slot } from '@fxstudio/contracts';
import { ProgrammerError } from './errors.ts';
import { joinPath, type FileSystemPort, type VolumeInfo } from './fs-port.ts';
import { validateIntelHex } from './intel-hex.ts';
import { RAM_FILE_NAME, isSlot, slotFileName } from './sandbox-names.ts';
import {
  AUDITION_STEPS,
  SANDBOX_NOTES,
  SANDBOX_UNVERIFIED,
  STOP_STEPS,
  flashConfirmedSteps,
  flashSteps,
  type SandboxGuide,
} from './sandbox-guide.ts';

/**
 * Sandbox pedal backend. The pedal's RP2040 runs CircuitPython and shows up as a USB drive; its firmware
 * programs the FXCore from hex files it finds on that drive. This backend only writes, lists and removes
 * those files. It never talks I2C (the firmware does), so it encodes no I2C facts.
 *
 * Firmware behaviour, all from Sandbox-FXCore `firmware/disk-hid/src/code.py` v4.6 (MIT; read locally, not
 * copied), cited by function:
 *  - `main()` runs the files **once, when the program starts**: it first calls `stop_execution()` (so any
 *    program running from RAM stops), then flashes **every** valid slot file it finds, then runs `output.hex`
 *    from RAM if it is valid. Slot files are never deleted, so each start flashes them again.
 *  - `find_valid_hex_files()`: `output.hex` must match exactly in lower case; `0.hex`..`F.hex` match in any
 *    case. A file that is empty after `strip()` is skipped ("zero bytes, skipping"); one that doesn't start
 *    with ':' is rejected.
 *  - Status light (`execute_unified_programming()`, `main()`): flash = 2 purple blinks of 10 ms, then solid
 *    green, held for 3 s (`time.sleep(3)`) and then turned off; RAM run = 2 blue blinks of 10 ms, then red
 *    that the main loop toggles between full and half brightness every 0.5 s; any failure = 5 red blinks of
 *    10 ms, then off.
 *
 * Because `main()` reads the drive only at start-up (`find_valid_hex_files()`, line 1328, before the
 * `while True:` loop at line 1357, which never lists the drive), the program has to start again after each
 * copy. Every guide therefore has "unplug the pedal and plug it back in" as a normal step, worded "usually
 * needed": Steve was told the pedal needs it (secondhand, **UNVERIFIED** on a real pedal). CircuitPython's
 * auto-reload, which `boot.py`/`code.py` don't disable, may also restart it by itself; replugging then does
 * no harm.
 *
 * There is no read-back on this path, so a flash is confirmed only by the user watching the light. The flow:
 * `startFlash` writes `N.hex` → the user watches the light → `finishFlash(…, 'went-green')` removes `N.hex`
 * (or `'remove-anyway'` if they give up). Only an explicit user answer removes a slot file.
 */

export const SANDBOX_MSC_ID = 'sandbox-msc';

/** Turns an assembled image into Intel HEX text (A1's `toolchain.toHex`). */
export type HexSerializer = (img: ProgramImage) => string;

export interface SandboxMscOptions {
  fs: FileSystemPort;
  /** A1's `toolchain.toHex`. Without it, `writeSlot`/`runFromRam` fail with a clear message. */
  hexSerializer?: HexSerializer;
  /** List CircuitPython drives that can't be confirmed as a Sandbox (default true; the user still picks). */
  includeUnconfirmed?: boolean;
}

/*
 * Detection (UNVERIFIED on real hardware):
 *  - "confirmed": the drive root holds `hardware_id.json` with `"device_type": "FXCore Sandbox"`.
 *    Source: Sandbox-FXCore firmware/disk-hid/src/hardware_id.json.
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

/** What the pedal will do at its next start, read from the files on its drive. */
export interface SandboxDriveState {
  /** `output.hex` holds a program (non-empty, starts with ':'), so the pedal runs it from RAM at each start. */
  auditionLoaded: boolean;
  /** Slot files on the drive, in slot order. Each is flashed again at every start until removed. */
  slotFiles: { slot: Slot; fileName: string }[];
}

/** Result of `audition` / `stop`: the file written and what to tell the user. */
export interface SandboxActionResult {
  path: string;
  guide: SandboxGuide;
}

/** Result of `startFlash`: the slot file is on the drive and waits for the user's answer. */
export interface SandboxFlashPending extends SandboxActionResult {
  slot: Slot;
  fileName: string;
  /** True if `output.hex` holds a program: after the green light the pedal goes back to the audition. */
  auditionLoaded: boolean;
}

/** The user's answer after watching the light. */
export type FlashOutcome =
  /** "Yes, it turned green": the slot is stored; remove the slot file so it isn't flashed at every start. */
  | 'went-green'
  /** "No / not sure, remove it anyway": stop the pedal from retrying; the slot's contents are unknown. */
  | 'remove-anyway';

function volumeLabel(v: VolumeInfo): string {
  if (v.label) return v.label.toUpperCase();
  const parts = v.path.split(/[\\/]/).filter((p) => p !== '' && !p.endsWith(':'));
  return (parts[parts.length - 1] ?? '').toUpperCase();
}

function slotOfFileName(name: string): Slot | null {
  const m = /^([0-9A-Fa-f])\.hex$/i.exec(name);
  return m ? (parseInt(m[1]!, 16) as Slot) : null;
}

/** Same test as the firmware's `find_valid_hex_files()` for "this file holds a program". */
function holdsProgram(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.startsWith(':');
}

export class SandboxMscBackend implements ProgrammerBackend {
  readonly id = SANDBOX_MSC_ID;
  readonly label = 'Sandbox pedal (USB drive)';
  readonly capabilities = { runFromRam: true, writeSlot: true, readBack: false, eraseSlot: false } as const;
  /** User-facing caveats (ADR-010); show next to the device picker. */
  readonly notes: readonly string[] = SANDBOX_NOTES;
  /** Facts the guides rely on that nobody has checked on a real pedal yet. */
  readonly unverified: readonly string[] = SANDBOX_UNVERIFIED;

  private readonly fs: FileSystemPort;
  private readonly hexSerializer: HexSerializer | undefined;
  private readonly includeUnconfirmed: boolean;

  constructor(opts: SandboxMscOptions) {
    this.fs = opts.fs;
    this.hexSerializer = opts.hexSerializer;
    this.includeUnconfirmed = opts.includeUnconfirmed ?? true;
  }

  /**
   * Every drive that looks like a Sandbox, sorted by path. With two or more, the caller lets the user pick;
   * labels name the drive (and its path when two drives share a name) so they can be told apart.
   */
  async detect(): Promise<SandboxDeviceInfo[]> {
    const found: (SandboxDeviceInfo & { name: string })[] = [];
    const volumes = [...(await this.fs.listVolumes())].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    for (const v of volumes) {
      const confidence = await this.classify(v);
      if (!confidence) continue;
      if (confidence === 'possible' && !this.includeUnconfirmed) continue;
      found.push({
        id: `${SANDBOX_MSC_ID}:${v.path}`,
        backendId: SANDBOX_MSC_ID,
        label: '',
        path: v.path,
        confidence,
        name: v.label ?? v.path,
      });
    }
    const counts = new Map<string, number>();
    for (const d of found) counts.set(d.name.toUpperCase(), (counts.get(d.name.toUpperCase()) ?? 0) + 1);
    return found.map(({ name, ...d }) => {
      const where =
        (counts.get(name.toUpperCase()) ?? 0) > 1 && name !== d.path ? `${name} at ${d.path}` : name;
      const label =
        d.confidence === 'possible'
          ? `CircuitPython drive ${where} (might not be a Sandbox)`
          : `Sandbox pedal (${where})`;
      return { ...d, label };
    });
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

  // ---------------------------------------------------------------------------------------------------------
  // Audition / Stop

  /** Audition (the primary button): run `img` from the pedal's RAM. Nothing is stored in a slot. */
  async audition(device: DeviceInfo, img: ProgramImage): Promise<SandboxActionResult> {
    return this.auditionHex(device, this.serialize(img));
  }

  /** `audition` for already-serialised Intel HEX (e.g. a known-good test file). */
  async auditionHex(device: DeviceInfo, hexText: string): Promise<SandboxActionResult> {
    const root = await this.requireDevice(device);
    await this.refuseIfSlotFilesPending(root, null);
    const { path } = await this.writeRawHex(device, 'ram', hexText);
    return { path, guide: AUDITION_STEPS };
  }

  /** Contract form of `audition`. */
  async runFromRam(device: DeviceInfo, img: ProgramImage): Promise<void> {
    await this.audition(device, img);
  }

  /**
   * Stop: empty `output.hex`. At its next start the firmware stops the RAM program (`stop_execution()` is the
   * first thing `main()` does) and skips the empty file, so the pedal plays its stored programs again.
   */
  async stopRam(device: DeviceInfo): Promise<void> {
    await this.stop(device);
  }

  async stop(device: DeviceInfo): Promise<SandboxActionResult> {
    const root = await this.requireDevice(device);
    const path = joinPath(root, RAM_FILE_NAME);
    await this.write(path, '');
    return { path, guide: STOP_STEPS };
  }

  // ---------------------------------------------------------------------------------------------------------
  // Flash to slot

  /**
   * Flash (the secondary button, after the UI's confirmation): write `N.hex`. The returned guide tells the
   * user what the light will do; then ask whether it turned green and call `finishFlash` with the answer.
   *
   * Refuses (`PROG_SLOT_FILES_PENDING`) while a slot file for a *different* slot is on the drive, because the
   * firmware would flash that one again too. Clear it first with `finishFlash`. Rewriting the same slot's
   * file is allowed (a retry).
   */
  async startFlash(
    device: DeviceInfo,
    slot: Slot,
    img: ProgramImage,
    onProgress?: (p: number) => void,
  ): Promise<SandboxFlashPending> {
    return this.startFlashHex(device, slot, this.serialize(img), onProgress);
  }

  async startFlashHex(
    device: DeviceInfo,
    slot: Slot,
    hexText: string,
    onProgress: (p: number) => void = () => {},
  ): Promise<SandboxFlashPending> {
    if (!isSlot(slot)) throw badSlot(slot);
    const root = await this.requireDevice(device);
    const state = await this.readState(root);
    await this.refuseIfSlotFilesPending(root, slot, state);
    const { path } = await this.writeRawHex(device, slot, hexText, onProgress);
    return {
      slot,
      fileName: slotFileName(slot),
      path,
      auditionLoaded: state.auditionLoaded,
      guide: flashSteps(slot, state.auditionLoaded),
    };
  }

  /** Contract form of `startFlash`. The caller must still run the confirmation step (`finishFlash`). */
  async writeSlot(
    device: DeviceInfo,
    slot: Slot,
    img: ProgramImage,
    onProgress: (p: number) => void,
  ): Promise<void> {
    await this.startFlash(device, slot, img, onProgress);
  }

  /**
   * After the user answered: remove the slot file so the pedal stops flashing it at every start. Call this
   * only with the user's explicit answer. No replug is needed: the firmware reads slot files only at start-up
   * (`code.py` line 1328), so the removal matters only at the next start. A CircuitPython auto-reload, if it
   * happens, flashes nothing because the file is gone. Resolves `removed: false` if the file was already gone.
   */
  async finishFlash(
    device: DeviceInfo,
    slot: Slot,
    outcome: FlashOutcome,
  ): Promise<{ removed: boolean; guide: SandboxGuide }> {
    if (!isSlot(slot)) throw badSlot(slot);
    if (outcome !== 'went-green' && outcome !== 'remove-anyway') {
      throw ProgrammerError.of('PROG_BAD_OUTCOME', 'Tell the app whether the light turned green first.');
    }
    const root = await this.requireDevice(device);
    // Remove every spelling the firmware accepts for this slot (FAT is case-insensitive, so normally one).
    const names = (await this.listRoot(root)).filter((n) => slotOfFileName(n) === slot);
    if (names.length === 0) names.push(slotFileName(slot));
    let removed = false;
    for (const name of names) {
      const path = joinPath(root, name);
      try {
        removed = (await this.fs.removeFile(path)) || removed;
      } catch (e) {
        throw ProgrammerError.of(
          'PROG_REMOVE_FAILED',
          `Couldn't remove ${name} from the pedal. Check it is still plugged in and try again. Until it is ` +
            `removed, the pedal stores this program again every time it starts.`,
          `Removing ${path} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    return { removed, guide: flashConfirmedSteps(slot, outcome) };
  }

  /** What the pedal will do at its next start. Use it to show leftover slot files and the audition state. */
  async driveState(device: DeviceInfo): Promise<SandboxDriveState> {
    return this.readState(await this.requireDevice(device));
  }

  // ---------------------------------------------------------------------------------------------------------
  // Low level

  /**
   * Write already-serialised Intel HEX to a slot file or to `output.hex`. The text is validated first; a
   * malformed file is never written. Doesn't check for other pending slot files: prefer `auditionHex` /
   * `startFlashHex`.
   */
  async writeRawHex(
    device: DeviceInfo,
    target: Slot | 'ram',
    hexText: string,
    onProgress: (p: number) => void = () => {},
  ): Promise<{ path: string }> {
    if (target !== 'ram' && !isSlot(target)) throw badSlot(target);
    const check = validateIntelHex(hexText);
    if (!check.ok) throw new ProgrammerError(check.diagnostics);
    const root = await this.requireDevice(device);
    const path = joinPath(root, target === 'ram' ? RAM_FILE_NAME : slotFileName(target));
    onProgress(0);
    // Written byte-for-byte as given: the serializer's output is meant to match official FXCore Asm exactly.
    await this.write(path, hexText);
    onProgress(1);
    return { path };
  }

  private async write(path: string, contents: string): Promise<void> {
    try {
      await this.fs.writeFileAtomic(path, contents);
    } catch (e) {
      throw ProgrammerError.of(
        'PROG_WRITE_FAILED',
        "Couldn't copy the program to the pedal. Check it is still plugged in and try again.",
        `Writing ${path} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async listRoot(root: string): Promise<string[]> {
    try {
      return await this.fs.listDir(root);
    } catch (e) {
      throw ProgrammerError.of(
        'PROG_LIST_FAILED',
        "Couldn't look at the files on the pedal. Check it is still plugged in and try again.",
        `Listing ${root} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async readState(root: string): Promise<SandboxDriveState> {
    const names = await this.listRoot(root);
    const slotFiles = names
      .map((fileName) => ({ slot: slotOfFileName(fileName), fileName }))
      .filter((f): f is { slot: Slot; fileName: string } => f.slot !== null)
      .sort((a, b) => a.slot - b.slot || (a.fileName < b.fileName ? -1 : 1));
    let auditionLoaded = false;
    if (names.includes(RAM_FILE_NAME)) {
      auditionLoaded = holdsProgram(await this.fs.readText(joinPath(root, RAM_FILE_NAME)).catch(() => ''));
    }
    return { auditionLoaded, slotFiles };
  }

  private async refuseIfSlotFilesPending(
    root: string,
    allowedSlot: Slot | null,
    state?: SandboxDriveState,
  ): Promise<void> {
    const { slotFiles } = state ?? (await this.readState(root));
    const others = slotFiles.filter((f) => f.slot !== allowedSlot);
    if (others.length === 0) return;
    const list = others.map((f) => f.fileName).join(', ');
    throw ProgrammerError.of(
      'PROG_SLOT_FILES_PENDING',
      `The pedal still has a slot file on it (${list}). It stores that program again every time it starts. ` +
        `Finish or cancel that flash first.`,
      `Slot files on ${root}: ${list}. Clear them with finishFlash(device, slot, outcome).`,
    );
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

  /**
   * The device must still be there and still look like a Sandbox: a drive letter or mount point can be
   * reused by a different USB stick after the pedal is unplugged.
   */
  private async requireDevice(device: DeviceInfo): Promise<string> {
    if (device.backendId !== SANDBOX_MSC_ID || !device.path) {
      throw ProgrammerError.of(
        'PROG_WRONG_DEVICE',
        'That device is not a Sandbox drive.',
        `Device ${device.id} belongs to backend ${device.backendId}.`,
      );
    }
    const volume = (await this.fs.listVolumes().catch(() => [] as VolumeInfo[])).find(
      (v) => v.path === device.path,
    );
    if (!volume || !(await this.fs.exists(device.path).catch(() => false))) {
      throw ProgrammerError.of(
        'PROG_DEVICE_GONE',
        "The pedal's drive isn't there any more. Plug it back in and pick it again.",
        `${device.path} is not mounted.`,
      );
    }
    const confidence = await this.classify(volume);
    if (!confidence || (confidence === 'possible' && !this.includeUnconfirmed)) {
      throw ProgrammerError.of(
        'PROG_NOT_A_SANDBOX',
        "The drive at that place doesn't look like a Sandbox pedal any more. Pick the pedal again.",
        `${device.path} has no Sandbox marker, label or code.py.`,
      );
    }
    return device.path;
  }
}

function badSlot(slot: unknown): ProgrammerError {
  return ProgrammerError.of(
    'PROG_BAD_SLOT',
    'That program slot does not exist.',
    `Slot must be 0..15, got ${String(slot)}.`,
  );
}
