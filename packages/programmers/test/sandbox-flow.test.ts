import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DeviceInfo, ProgramImage, Slot } from '@fxstudio/contracts';
import { toolchain } from '@fxstudio/fxcore-core';
import {
  MemoryFileSystem,
  ProgrammerError,
  SandboxMscBackend,
  createSandboxBackend,
  createTauriSaveFile,
  createDefaultSaveFile,
  isSandboxProgramName,
  joinPath,
  AUDITION_STEPS,
  REPLUG_STEP,
  SANDBOX_NOTES,
  SANDBOX_UNVERIFIED,
  STOP_STEPS,
  flashConfirmedSteps,
  flashSteps,
  type InvokeFn,
} from '../src/index.ts';
import { GOOD_HEX, goodHexWith } from './hex-fixtures.ts';

const MARKER = JSON.stringify({ device_type: 'FXCore Sandbox', firmware_version: '2.4' });
const ROOT = '/media/u/SANDBOX-FX';

/**
 * What firmware 4.6 does with the drive when its program starts, modelled from
 * Sandbox-FXCore firmware/disk-hid/src/code.py `main()` and `find_valid_hex_files()` (MIT; behaviour only, no
 * code copied): stop any RAM program, flash every valid slot file (never deleting it), then run a valid
 * output.hex from RAM. "Valid" = non-empty after strip() and starting with ':'; output.hex must match exactly,
 * slot names in any case.
 */
async function boot(fs: MemoryFileSystem, root = ROOT) {
  const list = await fs.listDir(root);
  const valid = (name: string) => {
    const t = (fs.get(joinPath(root, name)) ?? '').trim();
    return t.length > 0 && t.startsWith(':');
  };
  const flashed = list
    .map((n) => /^([0-9A-F])\.HEX$/.exec(n.toUpperCase()))
    .filter((m, i): m is RegExpExecArray => m !== null && valid(list[i]!))
    .map((m) => parseInt(m[1]!, 16));
  return { flashed, runsFromRam: list.includes('output.hex') && valid('output.hex') };
}

function sandboxFs(extra: Record<string, string> = {}): MemoryFileSystem {
  return new MemoryFileSystem().addVolume(
    { path: ROOT, label: 'SANDBOX-FX' },
    { 'code.py': '', 'boot.py': '', 'hardware_id.json': MARKER, ...extra },
  );
}

function fakeImage(): ProgramImage {
  return {
    imageVersion: 1,
    name: 't',
    instructions: new Uint32Array(),
    presets: [],
    sections: [],
    digest: '',
  };
}

async function device(b: SandboxMscBackend): Promise<DeviceInfo> {
  const [d] = await b.detect();
  if (!d) throw new Error('no device');
  return d;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProgrammerError);
    return (e as ProgrammerError).diagnostics[0]!.code;
  }
  throw new Error('expected rejection');
}

describe('firmware model used by these tests', () => {
  it('matches the cited rules', async () => {
    const fs = sandboxFs({ 'output.hex': GOOD_HEX, '3.HEX': GOOD_HEX, 'a.hex': '  \n', '5.hex': 'junk' });
    expect(await boot(fs)).toEqual({ flashed: [3], runsFromRam: true });
  });
});

describe('Audition / Stop', () => {
  it('audition writes output.hex in lower case and the pedal would run it from RAM, flashing nothing', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs, hexSerializer: () => GOOD_HEX });
    const dev = await device(b);
    const res = await b.audition(dev, fakeImage());
    expect(res.path).toBe(`${ROOT}/output.hex`);
    expect(fs.storedName(res.path)).toBe(`${ROOT}/output.hex`);
    expect(fs.get(res.path)).toBe(GOOD_HEX);
    expect(await boot(fs)).toEqual({ flashed: [], runsFromRam: true });
    expect(res.guide.steps.join(' ')).toMatch(/pulses red/);
    expect(res.guide.steps.join(' ')).toMatch(/unplug the pedal/);
    expect(res.guide.ask).toBeUndefined();
  });

  it('stop writes an empty output.hex, which the pedal skips', async () => {
    const fs = sandboxFs({ 'output.hex': GOOD_HEX });
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    expect((await b.driveState(dev)).auditionLoaded).toBe(true);
    const res = await b.stop(dev);
    expect(fs.get(res.path)).toBe('');
    expect(await boot(fs)).toEqual({ flashed: [], runsFromRam: false });
    expect((await b.driveState(dev)).auditionLoaded).toBe(false);
    expect(res.guide.steps.join(' ')).toMatch(/red light stays off/);
    expect(res.guide.steps).toContain(REPLUG_STEP);
    // Contract form.
    fs.set(res.path, GOOD_HEX);
    await b.stopRam(dev);
    expect(fs.get(res.path)).toBe('');
  });

  it('stop works when there was no output.hex', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    await b.stop(await device(b));
    expect(fs.get(`${ROOT}/output.hex`)).toBe('');
  });

  it('audition refuses while a slot flash is waiting for its answer', async () => {
    const fs = sandboxFs({ '7.hex': GOOD_HEX });
    const b = new SandboxMscBackend({ fs });
    expect(await code(b.auditionHex(await device(b), GOOD_HEX))).toBe('PROG_SLOT_FILES_PENDING');
    expect(fs.writes).toEqual([]);
  });

  it('the real toolchain produces the committed known-good tremolo output.hex', async () => {
    const dir = fileURLToPath(new URL('../../../test/fixtures/hardware/sandbox-tremolo/', import.meta.url));
    const src = readFileSync(dir + 'tremolo.fxc', 'utf8');
    const want = readFileSync(dir + 'output.hex', 'utf8');
    const asm = toolchain.assemble(src, { name: 'tremolo' });
    expect(asm.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const fs = sandboxFs();
    const b = createSandboxBackend({ fs }); // default serializer = toolchain.toHex
    await b.audition(await device(b), asm.image!);
    expect(fs.get(`${ROOT}/output.hex`)).toBe(want);
  });
});

describe('Flash to slot', () => {
  it('writes N.hex, says what the light does, and removes the file only after the answer', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs, hexSerializer: () => goodHexWith(3) });
    const dev = await device(b);
    const progress: number[] = [];
    const pending = await b.startFlash(dev, 3, fakeImage(), (p) => progress.push(p));
    expect(pending).toMatchObject({
      slot: 3,
      fileName: '3.hex',
      path: `${ROOT}/3.hex`,
      auditionLoaded: false,
    });
    expect(progress).toEqual([0, 1]);
    expect(await boot(fs)).toEqual({ flashed: [3], runsFromRam: false });
    const text = pending.guide.steps.join(' ');
    expect(text).toMatch(/purple/);
    expect(text).toMatch(/solid green for about 3 seconds/);
    expect(text).toMatch(/unplug the pedal/);
    expect(text).not.toMatch(/audition is still loaded/);
    expect(pending.guide.ask?.question).toMatch(/green/);

    // Nothing is removed until the user answers; every start would flash it again.
    expect(await boot(fs)).toEqual({ flashed: [3], runsFromRam: false });
    expect(fs.removals).toEqual([]);
    expect((await b.driveState(dev)).slotFiles).toEqual([{ slot: 3, fileName: '3.hex' }]);

    const done = await b.finishFlash(dev, 3, 'went-green');
    expect(done.removed).toBe(true);
    expect(done.guide.title).toBe('Slot 3 saved');
    expect(fs.removals).toEqual([`${ROOT}/3.hex`]);
    expect(await boot(fs)).toEqual({ flashed: [], runsFromRam: false });
    // A repeated answer is harmless.
    expect((await b.finishFlash(dev, 3, 'went-green')).removed).toBe(false);
  });

  it('warns that a loaded audition comes back after the green light', async () => {
    const fs = sandboxFs({ 'output.hex': GOOD_HEX });
    const b = new SandboxMscBackend({ fs });
    const pending = await b.startFlashHex(await device(b), 12, goodHexWith(12));
    expect(pending.fileName).toBe('C.hex');
    expect(pending.auditionLoaded).toBe(true);
    expect(pending.guide.steps.join(' ')).toMatch(/audition is still loaded/);
    expect(await boot(fs)).toEqual({ flashed: [12], runsFromRam: true });
  });

  it('"remove anyway" removes the file and says the slot is not confirmed', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    await b.startFlashHex(dev, 0, GOOD_HEX);
    const done = await b.finishFlash(dev, 0, 'remove-anyway');
    expect(done.removed).toBe(true);
    expect(done.guide.steps.join(' ')).toMatch(/may still hold its old program/);
    expect(await boot(fs)).toEqual({ flashed: [], runsFromRam: false });
  });

  it('refuses a second slot while another slot file is on the drive, but allows a retry of the same slot', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    await b.startFlashHex(dev, 3, goodHexWith(1));
    expect(await code(b.startFlashHex(dev, 4, GOOD_HEX))).toBe('PROG_SLOT_FILES_PENDING');
    await b.startFlashHex(dev, 3, goodHexWith(2));
    expect(fs.get(`${ROOT}/3.hex`)).toBe(goodHexWith(2));
    expect(fs.writes.map((w) => w.path)).toEqual([`${ROOT}/3.hex`, `${ROOT}/3.hex`]);
  });

  it('finds and removes a leftover slot file in any case the firmware accepts', async () => {
    const fs = sandboxFs({ 'b.HEX': GOOD_HEX, '2.hex': GOOD_HEX, 'output.hex': '' });
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    expect(await b.driveState(dev)).toEqual({
      auditionLoaded: false,
      slotFiles: [
        { slot: 2, fileName: '2.hex' },
        { slot: 11, fileName: 'b.HEX' },
      ],
    });
    await b.finishFlash(dev, 11, 'remove-anyway');
    await b.finishFlash(dev, 2, 'went-green');
    expect(fs.removals).toEqual([`${ROOT}/b.HEX`, `${ROOT}/2.hex`]);
    expect((await b.driveState(dev)).slotFiles).toEqual([]);
  });

  it('needs an explicit answer and a real slot', async () => {
    const fs = sandboxFs({ '3.hex': GOOD_HEX });
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    expect(await code(b.finishFlash(dev, 3, undefined as never))).toBe('PROG_BAD_OUTCOME');
    expect(await code(b.finishFlash(dev, 3, 'yes' as never))).toBe('PROG_BAD_OUTCOME');
    expect(await code(b.finishFlash(dev, 16 as Slot, 'went-green'))).toBe('PROG_BAD_SLOT');
    expect(await code(b.startFlashHex(dev, -1 as Slot, GOOD_HEX))).toBe('PROG_BAD_SLOT');
    expect(fs.removals).toEqual([]);
  });

  it('explains a failed removal', async () => {
    const fs = sandboxFs({ '3.hex': GOOD_HEX });
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    fs.failNextRemove = new Error('EIO');
    expect(await code(b.finishFlash(dev, 3, 'went-green'))).toBe('PROG_REMOVE_FAILED');
    expect(await boot(fs)).toEqual({ flashed: [3], runsFromRam: false });
  });

  it('writeSlot (contract) starts the same flow', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs, hexSerializer: () => GOOD_HEX });
    await b.writeSlot(await device(b), 15, fakeImage(), () => {});
    expect(fs.get(`${ROOT}/F.hex`)).toBe(GOOD_HEX);
  });
});

describe('several drives', () => {
  it('lists every Sandbox, tells same-named drives apart, and writes only to the chosen one', async () => {
    const fs = new MemoryFileSystem()
      .addVolume({ path: 'E:\\', label: 'SANDBOX-FX' }, { 'code.py': '', 'hardware_id.json': MARKER })
      .addVolume({ path: 'F:\\', label: 'SANDBOX-FX' }, { 'code.py': '', 'hardware_id.json': MARKER })
      .addVolume({ path: 'G:\\', label: 'USB STICK' }, { 'notes.txt': '' });
    const b = new SandboxMscBackend({ fs });
    const found = await b.detect();
    expect(found.map((d) => d.label)).toEqual([
      'Sandbox pedal (SANDBOX-FX at E:\\)',
      'Sandbox pedal (SANDBOX-FX at F:\\)',
    ]);
    await b.auditionHex(found[1]!, GOOD_HEX);
    expect(fs.writes.map((w) => w.path)).toEqual(['F:\\output.hex']);
  });

  it('macOS gives a second same-named drive another folder name; both are found by their marker', async () => {
    const fs = new MemoryFileSystem()
      .addVolume(
        { path: '/Volumes/SANDBOX-FX', label: 'SANDBOX-FX' },
        { 'code.py': '', 'hardware_id.json': MARKER },
      )
      .addVolume(
        { path: '/Volumes/SANDBOX-FX 1', label: 'SANDBOX-FX 1' },
        { 'code.py': '', 'hardware_id.json': MARKER },
      );
    const found = await new SandboxMscBackend({ fs }).detect();
    expect(found.map((d) => d.label)).toEqual(['Sandbox pedal (SANDBOX-FX)', 'Sandbox pedal (SANDBOX-FX 1)']);
  });

  it('refuses a device whose drive letter now belongs to something else', async () => {
    const fs = new MemoryFileSystem().addVolume(
      { path: 'E:\\', label: 'SANDBOX-FX' },
      { 'code.py': '', 'hardware_id.json': MARKER },
    );
    const b = new SandboxMscBackend({ fs });
    const dev = await device(b);
    const other = new MemoryFileSystem().addVolume({ path: 'E:\\', label: 'USB STICK' }, { 'notes.txt': '' });
    const b2 = new SandboxMscBackend({ fs: other });
    expect(await code(b2.auditionHex(dev, GOOD_HEX))).toBe('PROG_NOT_A_SANDBOX');
    expect(await code(b2.stop(dev))).toBe('PROG_NOT_A_SANDBOX');
    expect(other.writes).toEqual([]);
    const empty = new SandboxMscBackend({ fs: new MemoryFileSystem() });
    expect(await code(empty.stop(dev))).toBe('PROG_DEVICE_GONE');
  });
});

describe('file rules shared with the Rust commands', () => {
  it('only Sandbox program files in the drive root can be written or removed', async () => {
    const fs = sandboxFs();
    for (const name of ['code.py', 'boot.py', 'OUTPUT.HEX', 'lib/output.hex', 'x.txt']) {
      await expect(fs.writeFileAtomic(`${ROOT}/${name}`, 'x')).rejects.toThrow();
      await expect(fs.removeFile(`${ROOT}/${name}`)).rejects.toThrow();
    }
    await expect(fs.writeFileAtomic('/tmp/output.hex', 'x')).rejects.toThrow(/removable drive/);
    await fs.writeFileAtomic(`${ROOT}/output.hex`, '');
    await fs.writeFileAtomic(`${ROOT}/e.HEX`, GOOD_HEX);
    expect(isSandboxProgramName('output.hex')).toBe(true);
    expect(isSandboxProgramName('F.hex')).toBe(true);
    expect(isSandboxProgramName('Output.hex')).toBe(false);
    expect(isSandboxProgramName('10.hex')).toBe(false);
  });
});

describe('native save dialog bindings', () => {
  it('maps to save_text_file / save_bytes_file with camelCase arguments', async () => {
    const calls: [string, unknown][] = [];
    const invoke = (async (cmd: string, args?: Record<string, unknown>) => {
      calls.push([cmd, args]);
      return cmd === 'save_text_file' ? '/home/s/My pedal.fxc' : null;
    }) as InvokeFn;
    const save = createTauriSaveFile(invoke);
    const req = { suggestedName: 'My pedal', extension: 'fxc', filterName: 'FXCore assembly' };
    expect(await save.text(req, 'nop\n')).toBe('/home/s/My pedal.fxc');
    expect(await save.bytes({ ...req, title: 'Export' }, new Uint8Array([0, 255]))).toBeNull();
    expect(calls).toEqual([
      ['save_text_file', { ...req, title: null, contents: 'nop\n' }],
      ['save_bytes_file', { ...req, title: 'Export', contents: [0, 255] }],
    ]);
    expect(JSON.parse(JSON.stringify(calls[1]![1])).contents).toEqual([0, 255]);
  });

  it('is absent outside the desktop shell', () => {
    expect(createDefaultSaveFile()).toBeNull();
  });
});

describe('unplug and replug is a normal step after every copy', () => {
  it('comes right after the copy in audition, stop and flash, worded "usually needed", never as a fallback', () => {
    for (const g of [AUDITION_STEPS, STOP_STEPS, flashSteps(3, false), flashSteps(3, true)]) {
      expect(g.steps[1], g.title).toBe(REPLUG_STEP);
      expect(g.steps.join(' '), g.title).not.toMatch(
        /if the light doesn't change|within a few seconds|restarts by itself/i,
      );
    }
    expect(REPLUG_STEP).toMatch(/usually needed/);
    expect(REPLUG_STEP).not.toMatch(/must|required|always/i);
  });

  it('removing the slot file needs no replug (the firmware reads files only at start-up)', () => {
    for (const outcome of ['went-green', 'remove-anyway'] as const) {
      const text = flashConfirmedSteps(5, outcome).steps.join(' ');
      expect(text).toMatch(/don't need to unplug/);
      expect(text).not.toMatch(/restart once more/);
    }
  });

  it('the notes and open questions say the same, and the replug is marked as not yet tried', () => {
    expect(SANDBOX_NOTES.join(' ')).toMatch(/unplug it and plug it back in \(usually needed\)/);
    expect(SANDBOX_NOTES.join(' ')).not.toMatch(/restarts by itself|normally restarts/i);
    expect(SANDBOX_UNVERIFIED[0]).toMatch(/told him; nobody has tried/);
    expect(SANDBOX_UNVERIFIED[0]).toMatch(/nobody has tried it on a real pedal yet/);
  });
});
