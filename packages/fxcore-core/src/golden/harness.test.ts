import { describe, expect, it } from 'vitest';
import { diffHex, discoverGoldenCases } from './harness.ts';
import type { ReadonlyFs } from './harness.ts';

function memFs(files: Record<string, string>): ReadonlyFs {
  const dirs = new Set<string>();
  for (const f of Object.keys(files)) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  return {
    exists: (p) => p in files || dirs.has(p),
    readText: (p) => {
      const t = files[p];
      if (t === undefined) throw new Error(`no file ${p}`);
      return t;
    },
    listDir: (p) =>
      Object.keys(files)
        .filter((f) => f.startsWith(p + '/') && !f.slice(p.length + 1).includes('/'))
        .map((f) => f.slice(p.length + 1)),
  };
}

describe('discoverGoldenCases', () => {
  const fs = memFs({
    '/ref/ftxnoize-FXCore/Complete_FXC/b.fxc': '',
    '/ref/ftxnoize-FXCore/Complete_FXC/a.fxc': '',
    '/ref/ftxnoize-FXCore/Complete_FXC/c.fxc': '',
    '/ref/ftxnoize-FXCore/Complete_FXC/README.md': '',
    '/ref/golden/a.hex': '',
    '/ref/golden-provisional/a.hex': '',
    '/ref/golden-provisional/b.hex': '',
  });

  it('prefers official, falls back to provisional, sorts by name', () => {
    expect(discoverGoldenCases('/ref', fs)).toEqual([
      {
        name: 'a',
        fxcPath: '/ref/ftxnoize-FXCore/Complete_FXC/a.fxc',
        expectedHexPath: '/ref/golden/a.hex',
        provenance: 'official',
      },
      {
        name: 'b',
        fxcPath: '/ref/ftxnoize-FXCore/Complete_FXC/b.fxc',
        expectedHexPath: '/ref/golden-provisional/b.hex',
        provenance: 'provisional',
      },
      {
        name: 'c',
        fxcPath: '/ref/ftxnoize-FXCore/Complete_FXC/c.fxc',
        expectedHexPath: null,
        provenance: null,
      },
    ]);
  });

  it('returns nothing when the fixture folder is absent', () => {
    expect(discoverGoldenCases('/nowhere', fs)).toEqual([]);
  });
});

describe('diffHex', () => {
  const A = ':020000040000FA\r\n:0400000001020304F2\r\n:00000001FF\r\n';

  it('identical', () => {
    expect(diffHex(A, A)).toEqual({ identical: true, summary: 'identical' });
  });

  it('points at the first differing data byte', () => {
    const b = A.replace('01020304F2', '01020904EC');
    const d = diffHex(A, b);
    expect(d.identical).toBe(false);
    expect(d.first?.line).toBe(2);
    expect(d.summary).toContain('record 2');
    expect(d.summary).toContain('data byte 2');
    expect(d.summary).toContain(':0400000001020304F2');
    expect(d.summary).toContain(':0400000001020904EC');
  });

  it('detects line-ending and case differences', () => {
    expect(diffHex(A, A.replace(/\r\n/g, '\n')).summary).toContain('line endings differ');
    expect(diffHex(A, A.toLowerCase()).summary).toContain('case differs');
  });

  it('detects address and missing/extra records', () => {
    expect(diffHex(A, A.replace(':04000000', ':04001000').replace('F2\r', 'E2\r')).summary).toContain(
      'address differs',
    );
    const short = A.split('\r\n').slice(0, 2).join('\r\n') + '\r\n';
    expect(diffHex(A, short).summary).toContain('missing records');
    expect(diffHex(short, A).summary).toContain('extra records');
  });
});
