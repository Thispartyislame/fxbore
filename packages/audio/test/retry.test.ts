import { describe, expect, it, vi } from 'vitest';
import { shareUntilFailure } from '../src/retry.ts';

/** A promise with its resolve/reject handles. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('shareUntilFailure', () => {
  it('fails once, then the next call tries again and succeeds', async () => {
    const make = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error('first'))
      .mockResolvedValueOnce(7);
    const get = shareUntilFailure(make);
    await expect(get()).rejects.toThrow('first');
    await expect(get()).resolves.toBe(7);
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('a synchronous throw is not kept either', async () => {
    const make = vi
      .fn<() => Promise<number>>()
      .mockImplementationOnce(() => {
        throw new Error('sync');
      })
      .mockResolvedValueOnce(1);
    const get = shareUntilFailure(make);
    await expect(get()).rejects.toThrow('sync');
    await expect(get()).resolves.toBe(1);
  });

  it('two concurrent calls share one attempt', async () => {
    const d = deferred<string>();
    const make = vi.fn(() => d.promise);
    const get = shareUntilFailure(make);
    const a = get();
    const b = get();
    expect(make).toHaveBeenCalledTimes(1);
    d.resolve('node');
    await expect(Promise.all([a, b])).resolves.toEqual(['node', 'node']);
  });

  it('concurrent calls on a failing attempt both reject; the call after that retries', async () => {
    const d = deferred<string>();
    const make = vi.fn<() => Promise<string>>().mockReturnValueOnce(d.promise).mockResolvedValueOnce('ok');
    const get = shareUntilFailure(make);
    const a = get();
    const b = get();
    d.reject(new Error('boom'));
    await expect(a).rejects.toThrow('boom');
    await expect(b).rejects.toThrow('boom');
    expect(make).toHaveBeenCalledTimes(1);
    await expect(get()).resolves.toBe('ok');
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('success is cached', async () => {
    const make = vi.fn(async () => ({ id: 1 }));
    const get = shareUntilFailure(make);
    const first = await get();
    expect(await get()).toBe(first);
    expect(await get()).toBe(first);
    expect(make).toHaveBeenCalledTimes(1);
  });
});
