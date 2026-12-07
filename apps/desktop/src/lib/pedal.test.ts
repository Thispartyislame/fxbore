import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ProgramImage, Slot } from '@fxstudio/contracts';
import { toolchain } from '@fxstudio/fxcore-core';
import { SandboxMscBackend } from '@fxstudio/programmers';
import {
  blocks,
  compilePatch,
  createSandboxBackend,
  MemoryFileSystem,
  ProgrammerError,
  type FileSystemPort,
} from '../services.ts';
import { buildDemoPatch, demoParams } from './hearIt.ts';
import { createPedalStore, type PedalStore } from './pedal.ts';
import { explainPedalError, PEDAL_ERRORS } from './pedalErrors.ts';
import {
  AUDITION_GUIDE,
  PEDAL_NOTES,
  PEDAL_UNVERIFIED,
  REPLUG_STEP,
  SAYS_REPLUG_IS_FALLBACK,
  STOP_GUIDE,
} from './pedalSteps.ts';
import { SANDBOX_NOTES, SANDBOX_UNVERIFIED } from '../services.ts';

const ROOT = '/media/u/SANDBOX-FX';
const MARKER = JSON.stringify({ device_type: 'FXCore Sandbox' });

/** A Sandbox drive as firmware 4.6 leaves it, plus any extra files. */
function pedalFs(extra: Record<string, string> = {}, root = ROOT): MemoryFileSystem {
  return new MemoryFileSystem().addVolume(
    { path: root, label: 'SANDBOX-FX' },
    { 'code.py': '', 'boot.py': '', 'hardware_id.json': MARKER, ...extra },
  );
}

/** A real program: the Gain block's Hear-it demo, compiled and assembled by the real pipeline. */
function realImage(): ProgramImage {
  const d = buildDemoPatch(blocks.get('util.gain')!, demoParams(blocks.get('util.gain')!, 'demo'));
  if (!d.ok) throw new Error(d.reason);
  const img = compilePatch(d.graph).image;
  if (!img) throw new Error('the demo patch did not compile');
  return img;
}
const IMG = realImage();
const HEX = toolchain.toHex(IMG);

async function ready(fs: FileSystemPort = pedalFs()): Promise<PedalStore> {
  const s = createPedalStore(createSandboxBackend({ fs }), { desktop: true });
  await s.getState().scan();
  return s;
}

/** Every write and removal the fake drive saw. */
const touched = (fs: MemoryFileSystem) => [...fs.writes.map((w) => w.path), ...fs.removals];

describe('pedal panel: finding the pedal', () => {
  it('looking for pedals only reads: one pedal is picked, its files are read, nothing is written', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    const st = s.getState();
    expect(st.scanned).toBe(true);
    expect(st.devices.map((d) => d.path)).toEqual([ROOT]);
    expect(st.deviceId).toBe(st.devices[0]!.id);
    expect(st.drive).toEqual({ auditionLoaded: false, slotFiles: [] });
    expect(touched(fs)).toEqual([]);
  });

  it('with two pedals the user must pick one; with none, nothing is picked', async () => {
    const fs = pedalFs();
    fs.addVolume({ path: '/media/u/SANDBOX-FX1', label: 'SANDBOX-FX' }, { 'hardware_id.json': MARKER });
    const two = await ready(fs);
    expect(two.getState().devices).toHaveLength(2);
    expect(two.getState().deviceId).toBeNull();
    await two.getState().selectDevice(two.getState().devices[1]!.id);
    expect(two.getState().drive).toEqual({ auditionLoaded: false, slotFiles: [] });

    const none = await ready(new MemoryFileSystem());
    expect(none.getState().devices).toEqual([]);
    expect(none.getState().deviceId).toBeNull();
  });

  it('without a pedal or a program, the buttons explain instead of writing', async () => {
    const fs = new MemoryFileSystem();
    const s = await ready(fs);
    await s.getState().audition(IMG);
    expect(s.getState().problem?.code).toBe('APP_NO_DEVICE');
    s.getState().requestFlash();
    expect(s.getState().confirming).toBeNull();

    const p = await ready(pedalFs());
    await p.getState().audition(null);
    expect(p.getState().problem?.code).toBe('APP_NO_PROGRAM');
    expect(p.getState().problem?.next).toMatch(/Code tab/);
  });
});

describe('pedal panel: audition and stop', () => {
  it("Audition writes the exact program to output.hex and shows A4's steps; no slot is touched", async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    await s.getState().audition(IMG);
    expect(s.getState().problem).toBeNull();
    expect(fs.writes).toEqual([{ path: `${ROOT}/output.hex`, contents: HEX }]);
    expect(s.getState().guide).toEqual({ kind: 'audition', guide: AUDITION_GUIDE });
    expect(s.getState().drive).toEqual({ auditionLoaded: true, slotFiles: [] });
  });

  it('Stop empties output.hex and shows the stop steps', async () => {
    const fs = pedalFs({ 'output.hex': HEX });
    const s = await ready(fs);
    expect(s.getState().drive?.auditionLoaded).toBe(true);
    await s.getState().stop();
    expect(fs.writes).toEqual([{ path: `${ROOT}/output.hex`, contents: '' }]);
    expect(s.getState().guide).toEqual({ kind: 'stop', guide: STOP_GUIDE });
    expect(s.getState().drive?.auditionLoaded).toBe(false);
  });

  it('one action at a time: a second click while busy writes nothing more', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    await Promise.all([s.getState().audition(IMG), s.getState().audition(IMG)]);
    expect(fs.writes).toHaveLength(1);
  });
});

describe('pedal panel: flash to slot', () => {
  it('asks first: requesting a flash writes nothing; cancel writes nothing', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    s.getState().setSlot(3);
    s.getState().requestFlash();
    expect(s.getState().confirming).toBe(3);
    expect(touched(fs)).toEqual([]);
    s.getState().cancelFlash();
    expect(s.getState().confirming).toBeNull();
    // Confirming after a cancel does nothing either: there is nothing to confirm.
    await s.getState().confirmFlash(IMG);
    expect(touched(fs)).toEqual([]);
    expect(s.getState().guide).toBeNull();
  });

  it('confirm writes 3.hex, asks about the light; "it turned green" removes the file', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    s.getState().setSlot(3);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    expect(fs.writes).toEqual([{ path: `${ROOT}/3.hex`, contents: HEX }]);
    const g = s.getState().guide;
    expect(g?.kind).toBe('flash-pending');
    expect(g?.kind === 'flash-pending' && g.slot).toBe(3);
    expect(g?.guide.ask?.question).toBe('Did the light turn solid green?');
    expect(s.getState().drive?.slotFiles).toEqual([{ slot: 3, fileName: '3.hex' }]);
    // Nothing is removed until the user answers.
    expect(fs.removals).toEqual([]);

    await s.getState().answerFlash(3, 'went-green');
    expect(fs.removals).toEqual([`${ROOT}/3.hex`]);
    expect(s.getState().guide).toMatchObject({ kind: 'flash-done', guide: { title: 'Slot 3 saved' } });
    expect(s.getState().drive?.slotFiles).toEqual([]);
  });

  it('"not sure, remove it anyway" removes the file and says the slot is not confirmed', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    s.getState().setSlot(12);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    expect(fs.writes.map((w) => w.path)).toEqual([`${ROOT}/C.hex`]);
    await s.getState().answerFlash(12, 'remove-anyway');
    expect(fs.removals).toEqual([`${ROOT}/C.hex`]);
    expect(s.getState().guide).toMatchObject({
      kind: 'flash-done',
      guide: { title: 'Slot 12 not confirmed' },
    });
  });

  it('a slot file left from earlier shows up as waiting on the pedal and can be answered', async () => {
    const fs = pedalFs({ '5.HEX': HEX });
    const s = await ready(fs);
    expect(s.getState().drive?.slotFiles).toEqual([{ slot: 5, fileName: '5.HEX' }]);
    await s.getState().answerFlash(5, 'went-green');
    expect(fs.removals).toEqual([`${ROOT}/5.HEX`]);
  });
});

describe('pedal panel: unplug and replug is a normal step after every write', () => {
  it('audition, stop and flash steps say to replug right after the copy, honestly ("usually needed")', async () => {
    const fs = pedalFs({ 'output.hex': HEX });
    const s = await ready(fs);
    s.getState().setSlot(3);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    const flash = s.getState().guide!.guide;
    for (const g of [AUDITION_GUIDE, STOP_GUIDE, flash]) {
      expect(g.steps[1], g.title).toBe(REPLUG_STEP);
      // Not offered as a fallback for when nothing happens.
      expect(g.steps.join(' '), g.title).not.toMatch(/if the light doesn't change|within a few seconds/i);
    }
    expect(REPLUG_STEP).toMatch(/usually needed/);
    expect(REPLUG_STEP).not.toMatch(/must|required|always/i);
    // The audition was still loaded: the flash steps say the pedal goes back to it.
    expect(flash.steps.join(' ')).toMatch(/audition is still loaded/);
    expect(flash.ask?.question).toBe('Did the light turn solid green?');
    await s.getState().answerFlash(3, 'went-green');
    expect(s.getState().guide!.guide.steps.join(' ')).toMatch(/don't need to unplug/);
  });

  it("A4's notes that call replugging a fallback are replaced, the rest kept", () => {
    // If A4 rewords these, this fails so the replacement is looked at again.
    expect(SANDBOX_NOTES.filter(SAYS_REPLUG_IS_FALLBACK)).toHaveLength(1);
    expect(SANDBOX_UNVERIFIED.filter(SAYS_REPLUG_IS_FALLBACK)).toHaveLength(1);
    expect(PEDAL_NOTES).toHaveLength(SANDBOX_NOTES.length);
    expect(PEDAL_NOTES.filter(SAYS_REPLUG_IS_FALLBACK)).toEqual([]);
    expect(PEDAL_UNVERIFIED.filter(SAYS_REPLUG_IS_FALLBACK)).toEqual([]);
    expect(PEDAL_UNVERIFIED[0]).toMatch(/secondhand/);
    expect(PEDAL_UNVERIFIED).toHaveLength(SANDBOX_UNVERIFIED.length);
  });
});

describe('pedal panel: every error gets a plain message and a next step', () => {
  it('PROG_SLOT_FILES_PENDING: audition and flash refuse while another slot file is waiting', async () => {
    const fs = pedalFs({ '5.hex': HEX });
    const s = await ready(fs);
    await s.getState().audition(IMG);
    expect(s.getState().problem?.code).toBe('PROG_SLOT_FILES_PENDING');
    s.getState().setSlot(2);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    expect(s.getState().problem?.code).toBe('PROG_SLOT_FILES_PENDING');
    expect(s.getState().problem?.next).toMatch(/Did the light turn solid green/);
    expect(touched(fs)).toEqual([]);
  });

  it("PROG_NOT_A_SANDBOX: another USB drive took the pedal's place", async () => {
    let current: MemoryFileSystem = pedalFs();
    const port: FileSystemPort = {
      listVolumes: () => current.listVolumes(),
      readText: (p) => current.readText(p),
      writeFileAtomic: (p, c) => current.writeFileAtomic(p, c),
      exists: (p) => current.exists(p),
      listDir: (p) => current.listDir(p),
      removeFile: (p) => current.removeFile(p),
    };
    const s = await ready(port);
    current = new MemoryFileSystem().addVolume({ path: ROOT, label: 'USBSTICK' }, { 'notes.txt': 'hi' });
    await s.getState().audition(IMG);
    expect(s.getState().problem?.code).toBe('PROG_NOT_A_SANDBOX');
    expect(s.getState().problem?.next).toMatch(/Look for pedals/);
    expect(current.writes).toEqual([]);
  });

  it('PROG_REMOVE_FAILED: names the file to delete by hand', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    s.getState().setSlot(3);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    fs.failNextRemove = new Error('EIO');
    await s.getState().answerFlash(3, 'went-green');
    const p = s.getState().problem;
    expect(p?.code).toBe('PROG_REMOVE_FAILED');
    expect(p?.next).toContain('3.hex');
    expect(p?.detail).toContain('EIO');
    // The question is still on screen so the user can answer again.
    expect(s.getState().guide?.kind).toBe('flash-pending');
  });

  it('PROG_BAD_OUTCOME: an answer that is not one of the two buttons removes nothing', async () => {
    const fs = pedalFs({ '3.hex': HEX });
    const s = await ready(fs);
    await s.getState().answerFlash(3, 'maybe' as never);
    expect(s.getState().problem?.code).toBe('PROG_BAD_OUTCOME');
    expect(fs.removals).toEqual([]);
  });

  it('PROG_WRITE_FAILED, PROG_DEVICE_GONE and PROG_BAD_SLOT', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    fs.failNextWrite = new Error('EIO');
    await s.getState().audition(IMG);
    expect(s.getState().problem?.code).toBe('PROG_WRITE_FAILED');

    s.getState().setSlot(16 as Slot);
    s.getState().requestFlash();
    await s.getState().confirmFlash(IMG);
    expect(s.getState().problem?.code).toBe('PROG_BAD_SLOT');

    fs.volumes.length = 0; // unplugged
    await s.getState().stop();
    expect(s.getState().problem?.code).toBe('PROG_DEVICE_GONE');
    expect(touched(fs)).toEqual([]);
  });

  it('PROG_LIST_FAILED: the drive is there but its files cannot be listed', async () => {
    const fs = pedalFs();
    const s = await ready(fs);
    fs.listDir = async () => {
      throw new Error('EACCES');
    };
    await s.getState().audition(IMG);
    expect(s.getState().problem?.code).toBe('PROG_LIST_FAILED');
  });

  it('PROG_NO_HEX_SERIALIZER and HEX_MALFORMED are app bugs: nothing is written', async () => {
    const fs = pedalFs();
    const none = createPedalStore(new SandboxMscBackend({ fs }), { desktop: true });
    await none.getState().scan();
    await none.getState().audition(IMG);
    expect(none.getState().problem?.code).toBe('PROG_NO_HEX_SERIALIZER');

    const bad = createPedalStore(createSandboxBackend({ fs, hexSerializer: () => 'not a hex file' }), {
      desktop: true,
    });
    await bad.getState().scan();
    await bad.getState().audition(IMG);
    expect(bad.getState().problem?.code).toBe('HEX_MALFORMED');
    expect(bad.getState().problem?.message).toMatch(/bug in the app/);
    expect(fs.writes).toEqual([]);
  });

  it('an error that is not a ProgrammerError still gets a message and a next step', async () => {
    const fs = pedalFs();
    fs.listVolumes = async () => {
      throw new Error('desktop shell refused');
    };
    const s = createPedalStore(createSandboxBackend({ fs }), { desktop: true });
    await s.getState().scan();
    const p = s.getState().problem!;
    expect(p.code).toBe('PROG_UNKNOWN');
    expect(p.next).toMatch(/plugged in/);
    expect(p.detail).toContain('desktop shell refused');
  });

  it("covers every code A4's Sandbox backend and hex check can throw", () => {
    const src = ['sandbox-msc.ts', 'intel-hex.ts']
      .map((f) =>
        readFileSync(
          fileURLToPath(new URL(`../../../../packages/programmers/src/${f}`, import.meta.url)),
          'utf8',
        ),
      )
      .join('\n');
    const codes = new Set(
      [...src.matchAll(/(?:ProgrammerError\.of\(\s*|code:\s*)'([A-Z_]+)'/g)].map((m) => m[1]!),
    );
    expect(codes.size).toBeGreaterThanOrEqual(10);
    for (const code of codes) {
      expect(PEDAL_ERRORS[code], code).toBeDefined();
      const p = explainPedalError(ProgrammerError.of(code, 'backend words', 'detail'));
      expect(p.code).toBe(code);
      expect(p.title.length, code).toBeGreaterThan(5);
      expect(p.message.length, code).toBeGreaterThan(20);
      expect(p.next.length, code).toBeGreaterThan(10);
      // The backend's own words stay available one click deeper.
      expect(p.detail).toContain('backend words');
    }
  });
});
