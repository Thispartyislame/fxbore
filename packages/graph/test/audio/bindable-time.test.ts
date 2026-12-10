/**
 * "Every sound setting can follow a pot or a switch" (BINDABILITY.md in @fxstudio/blocks): multi-tap Echoes and
 * Fade, reverb Tone. Numbers at a few pot positions, a switch test per block, and the bound setting compared with
 * the same setting fixed. Real lower -> compile -> assemble -> emulator.
 */
import { describe, expect, it } from 'vitest';
import type { ParamBinding } from '@fxstudio/contracts';
import { c, db, FS, run, sine } from './harness.ts';
import {
  atPot,
  boundVsConst,
  chainOf,
  maxAbsDiff,
  onPot,
  onSwitch,
  pots,
  rmsOf,
  switches,
} from './bindable-harness.ts';

const log = (s: string) => console.log(s);

/** A single-sample click at sample 0. */
const click = (i: number) => (i === 0 ? 0.5 : 0);

describe('time.multitap: Echoes and Fade on a pot or a switch', () => {
  const T = 100; // ms: taps at T * i / n
  const others = { time: c(T), feedback: c(0) };
  const n = Math.round((T * FS) / 1000) + 50;
  /** Peak level of each echo of a click, at T * i / count. */
  const echoes = (params: Record<string, ParamBinding>, count: number, controls = pots()) => {
    const o = run(chainOf('time.multitap', { ...others, ...params }), { n, left: click, controls }).l;
    return Array.from({ length: count }, (_, k) => {
      const at = Math.round(((T * (k + 1)) / count) * (FS / 1000));
      return Math.max(...o.slice(at - 2, at + 3).map(Math.abs)) / 0.5;
    });
  };

  // ADR-030: the first echo is at half the input's loudness, so a held note cannot pile up past it.
  it('Fade on a pot: the first echo is half as loud, each next one Fade times the one before (pot 0, 0.5, 1)', () => {
    for (const p of [0, 0.5, 1]) {
      const f = atPot(10, 100, p) / 100;
      const e = echoes({ taps: c('4'), fade: onPot(0, 10, 100) }, 4, pots(p));
      log(
        `time.multitap fade pot ${p}: echo levels ${e.map((v) => v.toFixed(3)).join(' / ')} (model ${[0, 1, 2, 3].map((j) => (0.5 * f ** j).toFixed(3)).join(' / ')})`,
      );
      e.forEach((v, j) => expect(v).toBeCloseTo(0.5 * f ** j, 2));
    }
  });
  it('the Fade pot at 0.4 sounds like Fade fixed there', () => {
    const r = boundVsConst(
      'time.multitap',
      'fade',
      10,
      100,
      0.4,
      { ...others, taps: c('3') },
      {
        n: 9600,
        left: sine(300, 0.3),
      },
    );
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(1e-3);
  });
  it('Echoes on a pot: thirds give 2, 3 and 4 echoes, exactly as the fixed counts', () => {
    const counts = ['2', '3', '4'];
    [0.1, 0.5, 0.9].forEach((p, i) => {
      const g = (taps: ParamBinding, controls = pots()) =>
        run(chainOf('time.multitap', { ...others, fade: c(70), taps }), {
          n: 9600,
          left: sine(300, 0.3),
          controls,
        }).l;
      expect(maxAbsDiff(g(onPot(0, 0, 2), pots(p)), g(c(counts[i]!))), `pot ${p}`).toBe(0);
    });
    const e2 = echoes({ taps: onPot(0, 0, 2), fade: c(70) }, 4, pots(0.1));
    const e4 = echoes({ taps: onPot(0, 0, 2), fade: c(70) }, 4, pots(0.9));
    log(
      `time.multitap echoes pot 0.1: ${e2.map((v) => v.toFixed(2)).join(' / ')}; pot 0.9: ${e4.map((v) => v.toFixed(2)).join(' / ')}`,
    );
    expect(e2[0]).toBeLessThan(0.01); // nothing at T/4 with 2 echoes
    expect(e4[0]).toBeCloseTo(0.5, 2); // ADR-030: the first echo is half as loud
  });
  it('Echoes and Fade on switches (off = 2 echoes / 30%, on = 4 echoes / 90%)', () => {
    for (const on of [false, true]) {
      const params = { taps: onSwitch(0, 0, 2), fade: onSwitch(1, 30, 90) };
      const fixed = { taps: c(on ? '4' : '2'), fade: c(on ? 90 : 30) };
      const a = run(chainOf('time.multitap', { ...others, ...params }), {
        n: 9600,
        left: sine(300, 0.3),
        controls: switches(on, on),
      }).l;
      const b = run(chainOf('time.multitap', { ...others, ...fixed }), { n: 9600, left: sine(300, 0.3) }).l;
      log(`time.multitap switches ${on ? 'on' : 'off'}: max diff ${maxAbsDiff(a, b)}`);
      expect(maxAbsDiff(a, b)).toBeLessThan(1e-3);
    }
  });
});

describe('time.reverb: Tone on a pot or a switch', () => {
  const others = { decay: c(80), mix: c(100) };
  /** Brightness of the tail of a noise burst: RMS of its sample-to-sample change over its RMS, in dB. */
  const brightness = (tone: ParamBinding, controls = pots()) => {
    let seed = 1;
    const noise = Array.from({ length: FS / 20 }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return (seed / 2 ** 31 - 0.5) * 0.4;
    });
    const o = run(chainOf('time.reverb', { ...others, tone }), {
      n: FS / 2,
      left: (i) => noise[i] ?? 0,
      controls,
    }).l.slice(Math.round(FS * 0.3));
    return db(rmsOf(o.slice(1).map((v, i) => v - o[i]!)) / rmsOf(o));
  };
  it('the higher the Tone, the faster the highs die away (pot 0, 0.5, 1)', () => {
    const d = [0, 0.5, 1].map((p) => brightness(onPot(0, 0, 100), pots(p)));
    log(`time.reverb tail brightness at tone pot 0/0.5/1: ${d.map((v) => v.toFixed(1)).join(' / ')} dB`);
    expect(d[0]!).toBeGreaterThan(d[1]!);
    expect(d[1]!).toBeGreaterThan(d[2]!);
  });
  it('the Tone pot at 0.6 sounds like Tone fixed there; a switch picks 0% or 100%', () => {
    const r = boundVsConst('time.reverb', 'tone', 0, 100, 0.6, others, { n: 9600, left: sine(700, 0.3) });
    expect(maxAbsDiff(r.bound, r.fixed)).toBeLessThan(1e-3);
    for (const on of [false, true]) {
      const a = run(chainOf('time.reverb', { ...others, tone: onSwitch(0, 0, 100) }), {
        n: 9600,
        left: sine(700, 0.3),
        controls: switches(on),
      }).l;
      const b = run(chainOf('time.reverb', { ...others, tone: c(on ? 100 : 0) }), {
        n: 9600,
        left: sine(700, 0.3),
      }).l;
      log(`time.reverb tone switch ${on ? 'on' : 'off'}: max diff ${maxAbsDiff(a, b)}`);
      expect(maxAbsDiff(a, b)).toBeLessThan(1e-3);
    }
  });
});
