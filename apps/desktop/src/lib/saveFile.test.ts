import { describe, expect, it } from 'vitest';
import type { SaveFile } from '../services.ts';
import { saveNotice, saveUserFile } from './saveFile.ts';

type Req = Parameters<SaveFile['text']>[0];

function fakeSaver(answer: (req: Req, text: string) => Promise<string | null>) {
  const calls: { req: Req; text: string }[] = [];
  const saver: SaveFile = {
    text: (req, text) => {
      calls.push({ req, text });
      return answer(req, text);
    },
    bytes: () => Promise.reject(new Error('not used')),
  };
  return { saver, calls };
}

const noDownload = () => {
  throw new Error('must not download when the native dialog is there');
};

describe('saving files', () => {
  it("desktop app: uses the native dialog with A4's filters and a safe suggested name", async () => {
    const { saver, calls } = fakeSaver(async () => '/home/me/My-pedal.fxc');
    const o = await saveUserFile('fxc', 'My pedal!', 'code\n', saver, noDownload);
    expect(o).toEqual({ how: 'native', path: '/home/me/My-pedal.fxc' });
    expect(calls).toEqual([
      {
        req: {
          suggestedName: 'My-pedal',
          extension: 'fxc',
          filterName: 'FXCore assembly',
          title: 'Export assembly (.fxc)',
        },
        text: 'code\n',
      },
    ]);
    expect(saveNotice(o)).toEqual({ severity: 'info', message: 'Saved to /home/me/My-pedal.fxc' });
  });

  it('each kind gets its own extension', async () => {
    for (const [kind, ext] of [
      ['project', 'fxstudio'],
      ['fxc', 'fxc'],
      ['hex', 'hex'],
    ] as const) {
      const { saver, calls } = fakeSaver(async () => null);
      await saveUserFile(kind, 'x', '', saver, noDownload);
      expect(calls[0]!.req.extension).toBe(ext);
    }
  });

  it('the client test player: an .html file whose name keeps its spaces', async () => {
    const { saver, calls } = fakeSaver(async () => null);
    await saveUserFile('player', 'Awkward Teen Phase - test player', '<!doctype html>', saver, noDownload);
    expect(calls[0]!.req).toMatchObject({
      suggestedName: 'Awkward Teen Phase - test player',
      extension: 'html',
    });
    const got: string[] = [];
    const o = await saveUserFile('player', 'P - test player', '<p>', null, (name, _t, mime) =>
      got.push(name, mime),
    );
    expect(o).toEqual({ how: 'download', fileName: 'P - test player.html' });
    expect(got).toEqual(['P - test player.html', 'text/html']);
  });

  it('cancelling the dialog writes nothing and says nothing', async () => {
    const { saver } = fakeSaver(async () => null);
    const o = await saveUserFile('project', 'p', '{}', saver, noDownload);
    expect(o).toEqual({ how: 'cancelled' });
    expect(saveNotice(o)).toBeNull();
  });

  it('a failed write is reported in plain words, with the OS message one click deeper', async () => {
    const { saver } = fakeSaver(async () => {
      throw new Error('Permission denied (os error 13)');
    });
    const o = await saveUserFile('hex', 'p', ':00000001FF\n', saver, noDownload);
    expect(o).toEqual({ how: 'failed', message: 'Permission denied (os error 13)' });
    const n = saveNotice(o)!;
    expect(n.severity).toBe('error');
    expect(n.message).toMatch(/couldn't be saved/);
    expect(n.detail).toBe('Permission denied (os error 13)');
  });

  it('browser (no native dialog): falls back to the download, as before', async () => {
    const got: string[][] = [];
    const o = await saveUserFile('project', 'My pedal', '{}', null, (f, t, m) => got.push([f, t, m]));
    expect(o).toEqual({ how: 'download', fileName: 'My-pedal.fxstudio' });
    expect(got).toEqual([['My-pedal.fxstudio', '{}', 'application/json']]);
    expect(saveNotice(o)).toBeNull();
  });
});
