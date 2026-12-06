import { describe, expect, it } from 'vitest';
import type { DeviceInfo, ProgramImage, ProgrammerBackend } from '@fxstudio/contracts';
import {
  BACKENDS,
  MemoryFileSystem,
  ProgrammerError,
  SandboxMscBackend,
  createBackends,
  createTauriFileSystemPort,
  joinPath,
  slotFileName,
  type InvokeFn,
} from '../src/index.ts';
import { GOOD_HEX, goodHexWith } from './hex-fixtures.ts';

const MARKER = JSON.stringify({ device_type: 'FXCore Sandbox', firmware_version: '2.4' });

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

function sandboxFs(): MemoryFileSystem {
  return new MemoryFileSystem()
    .addVolume(
      { path: '/media/u/SANDBOX-FX', label: 'SANDBOX-FX' },
      { 'code.py': '', 'hardware_id.json': MARKER },
    )
    .addVolume({ path: '/media/u/USBSTICK', label: 'USBSTICK' }, { 'notes.txt': 'hi' });
}

async function firstDevice(b: SandboxMscBackend): Promise<DeviceInfo> {
  const [d] = await b.detect();
  if (!d) throw new Error('no device');
  return d;
}

async function rejection(p: Promise<unknown>): Promise<ProgrammerError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProgrammerError);
    return e as ProgrammerError;
  }
  throw new Error('expected rejection');
}

describe('SandboxMscBackend.detect', () => {
  it('finds a Sandbox by its hardware_id.json marker and ignores other drives', async () => {
    const b = new SandboxMscBackend({ fs: sandboxFs() });
    const found = await b.detect();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      id: 'sandbox-msc:/media/u/SANDBOX-FX',
      backendId: 'sandbox-msc',
      path: '/media/u/SANDBOX-FX',
      confidence: 'confirmed',
    });
  });

  it('classifies by label when the marker is missing or bogus', async () => {
    const fs = new MemoryFileSystem()
      .addVolume({ path: 'E:\\', label: 'SANDBOX' }, { 'code.py': '' })
      .addVolume({ path: 'F:\\', label: 'CIRCUITPY' }, { 'code.py': '', 'boot.py': '' })
      .addVolume({ path: 'G:\\', label: 'CIRCUITPY' }, { 'code.py': '', 'hardware_id.json': '{not json' })
      .addVolume({ path: 'H:\\', label: 'SANDBOX-FX' }, {}); // no code.py: not a CircuitPython drive
    const found = await new SandboxMscBackend({ fs }).detect();
    expect(found.map((d) => [d.path, d.confidence])).toEqual([
      ['E:\\', 'likely'],
      ['F:\\', 'possible'],
    ]);
    expect(found[1]!.label).toMatch(/might not be a Sandbox/);
  });

  it('uses the mount folder name when the OS reports no label, and can hide unconfirmed drives', async () => {
    const fs = new MemoryFileSystem()
      .addVolume({ path: '/Volumes/SANDBOX-FX' }, { 'code.py': '' })
      .addVolume({ path: '/Volumes/CIRCUITPY' }, { 'code.py': '', 'boot.py': '' });
    const all = await new SandboxMscBackend({ fs }).detect();
    expect(all.map((d) => d.confidence)).toEqual(['possible', 'likely']);
    const strict = await new SandboxMscBackend({ fs, includeUnconfirmed: false }).detect();
    expect(strict.map((d) => d.path)).toEqual(['/Volumes/SANDBOX-FX']);
  });

  it('reports capabilities and user-facing boot-time notes', () => {
    const b = new SandboxMscBackend({ fs: new MemoryFileSystem() });
    expect(b.capabilities).toEqual({ runFromRam: true, writeSlot: true, readBack: false, eraseSlot: false });
    expect(b.notes.join(' ')).toMatch(/starts up/);
    expect(b.unverified.length).toBeGreaterThan(0);
    const asContract: ProgrammerBackend = b;
    expect(asContract.readBack).toBeUndefined();
    expect(asContract.stopRam).toBeTypeOf('function');
  });
});

describe('SandboxMscBackend writes', () => {
  it('M0: writes a known-good hex to output.hex unchanged', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await firstDevice(b);
    const res = await b.writeRawHex(dev, 'ram', GOOD_HEX);
    expect(res.path).toBe('/media/u/SANDBOX-FX/output.hex');
    expect(fs.writes).toEqual([{ path: '/media/u/SANDBOX-FX/output.hex', contents: GOOD_HEX }]);
  });

  it('writes slots as 0.hex .. F.hex with the right separator and reports progress', async () => {
    const fs = new MemoryFileSystem().addVolume({ path: 'E:\\', label: 'SANDBOX-FX' }, { 'code.py': '' });
    const b = new SandboxMscBackend({ fs });
    const dev = await firstDevice(b);
    const progress: number[] = [];
    await b.writeRawHex(dev, 10, goodHexWith(10), (p) => progress.push(p));
    await b.writeRawHex(dev, 0, goodHexWith(0));
    expect(fs.writes.map((w) => w.path)).toEqual(['E:\\A.hex', 'E:\\0.hex']);
    expect(progress).toEqual([0, 1]);
  });

  it('never writes malformed hex', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await firstDevice(b);
    const e = await rejection(b.writeRawHex(dev, 'ram', ':00000001FE\n'));
    expect(e.diagnostics[0]!.code).toBe('HEX_MALFORMED');
    expect(fs.writes).toEqual([]);
  });

  it('rejects bad slots, foreign devices and unplugged drives', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await firstDevice(b);
    expect((await rejection(b.writeRawHex(dev, 16 as never, GOOD_HEX))).diagnostics[0]!.code).toBe(
      'PROG_BAD_SLOT',
    );
    const foreign = { ...dev, backendId: 'ft260' };
    expect((await rejection(b.writeRawHex(foreign, 1, GOOD_HEX))).diagnostics[0]!.code).toBe(
      'PROG_WRONG_DEVICE',
    );
    const gone = { ...dev, path: '/media/u/GONE' };
    expect((await rejection(b.writeRawHex(gone, 1, GOOD_HEX))).diagnostics[0]!.code).toBe('PROG_DEVICE_GONE');
    expect(fs.writes).toEqual([]);
  });

  it('turns a failed write into a beginner-friendly error', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs });
    const dev = await firstDevice(b);
    fs.failNextWrite = new Error('EIO');
    const e = await rejection(b.writeRawHex(dev, 3, GOOD_HEX));
    expect(e.diagnostics[0]).toMatchObject({ code: 'PROG_WRITE_FAILED' });
    expect(e.diagnostics[0]!.detail).toMatch(/3\.hex failed: EIO/);
  });

  it('writeSlot / runFromRam use the injected serializer', async () => {
    const fs = sandboxFs();
    const b = new SandboxMscBackend({ fs, hexSerializer: () => GOOD_HEX });
    const dev = await firstDevice(b);
    const progress: number[] = [];
    await b.writeSlot(dev, 15, fakeImage(), (p) => progress.push(p));
    // Audition is refused until the user has answered the flash (the slot file would be flashed again).
    await expect(b.runFromRam(dev, fakeImage())).rejects.toThrow(/slot file/);
    await b.finishFlash(dev, 15, 'went-green');
    await b.runFromRam(dev, fakeImage());
    expect(fs.writes.map((w) => w.path)).toEqual([
      '/media/u/SANDBOX-FX/F.hex',
      '/media/u/SANDBOX-FX/output.hex',
    ]);
    expect(progress).toEqual([0, 1]);
  });

  it('validates serializer output too, and explains a missing serializer', async () => {
    const fs = sandboxFs();
    const dev = await firstDevice(new SandboxMscBackend({ fs }));
    const noSer = new SandboxMscBackend({ fs });
    expect((await rejection(noSer.runFromRam(dev, fakeImage()))).diagnostics[0]!.code).toBe(
      'PROG_NO_HEX_SERIALIZER',
    );
    const badSer = new SandboxMscBackend({ fs, hexSerializer: () => 'nope' });
    expect((await rejection(badSer.writeSlot(dev, 1, fakeImage(), () => {}))).diagnostics[0]!.code).toBe(
      'HEX_MALFORMED',
    );
    expect(fs.writes).toEqual([]);
  });
});

describe('helpers and wiring', () => {
  it('slotFileName uses an upper-case hex digit and lower-case extension', () => {
    expect(slotFileName(0)).toBe('0.hex');
    expect(slotFileName(11)).toBe('B.hex');
    expect(slotFileName(15)).toBe('F.hex');
  });

  it('joinPath handles POSIX and Windows roots', () => {
    expect(joinPath('/Volumes/SANDBOX-FX', 'a')).toBe('/Volumes/SANDBOX-FX/a');
    expect(joinPath('/Volumes/SANDBOX-FX/', 'a')).toBe('/Volumes/SANDBOX-FX/a');
    expect(joinPath('E:\\', 'a')).toBe('E:\\a');
  });

  it('BACKENDS lists the Sandbox backend first and finds nothing outside Tauri', async () => {
    expect(BACKENDS.map((b) => b.id)).toEqual(['sandbox-msc']);
    expect(await BACKENDS[0]!.detect()).toEqual([]);
  });

  it('the Tauri port maps calls to the Rust command names', async () => {
    const calls: [string, unknown][] = [];
    const invoke = (async (cmd: string, args?: Record<string, unknown>) => {
      calls.push([cmd, args]);
      return cmd === 'list_volumes' ? [] : cmd === 'path_exists' ? true : '';
    }) as InvokeFn;
    const port = createTauriFileSystemPort(invoke);
    await port.listVolumes();
    await port.readText('/x');
    await port.writeFileAtomic('/y', 'z');
    await port.exists('/w');
    await port.listDir('/v');
    await port.removeFile('/v/3.hex');
    expect(calls).toEqual([
      ['list_volumes', undefined],
      ['read_text_file', { path: '/x' }],
      ['write_file_atomic', { path: '/y', contents: 'z' }],
      ['path_exists', { path: '/w' }],
      ['list_dir', { path: '/v' }],
      ['remove_program_file', { path: '/v/3.hex' }],
    ]);
  });

  it('createBackends accepts an injected file system', async () => {
    const [b] = createBackends({ fs: sandboxFs() });
    expect(await b!.detect()).toHaveLength(1);
  });
});
