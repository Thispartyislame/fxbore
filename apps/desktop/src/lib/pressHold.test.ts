import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPressHold, MIN_PRESS_MS } from './pressHold.ts';

describe('press buttons hold each press long enough to be heard (ADR-029)', () => {
  let t = 0;
  let log: boolean[] = [];
  const make = () =>
    createPressHold(
      (d) => log.push(d),
      MIN_PRESS_MS,
      () => t,
    );
  const wait = (ms: number) => {
    t += ms;
    vi.advanceTimersByTime(ms);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    t = 1000;
    log = [];
  });
  afterEach(() => vi.useRealTimers());

  it('a long press: down, then up when let go; its click adds nothing', () => {
    const h = make();
    h.press();
    wait(200);
    h.release();
    h.click();
    expect(log).toEqual([true, false]);
  });

  it('a fast click stays down for the shortest press', () => {
    const h = make();
    h.press();
    wait(1);
    h.release();
    h.click();
    expect(log).toEqual([true]);
    wait(MIN_PRESS_MS - 2);
    expect(log).toEqual([true]);
    wait(1);
    expect(log).toEqual([true, false]);
  });

  it('a click with no press before it (a screen reader) is one whole press', () => {
    const h = make();
    h.click();
    wait(MIN_PRESS_MS);
    expect(log).toEqual([true, false]);
    wait(1000);
    h.click();
    wait(MIN_PRESS_MS);
    expect(log).toEqual([true, false, true, false]);
  });

  it('a second press while the first is still held over merges into it; release twice is harmless', () => {
    const h = make();
    h.press();
    h.release();
    h.press();
    wait(100);
    h.release();
    h.release();
    expect(log).toEqual([true, false]);
  });
});
