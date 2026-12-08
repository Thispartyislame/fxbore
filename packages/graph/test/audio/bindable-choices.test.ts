/**
 * "Every sound setting can follow a pot or a switch" (BINDABILITY.md in @fxstudio/blocks): the remaining choices
 * and the LED's settings. Pan's polarity switches, the LFO's phase, and the LED's mode and turn-on point, each on
 * a switch and on a pot, compared with the same setting fixed. Real lower -> compile -> assemble -> emulator.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { c, FS, patch, run, sine } from './harness.ts';
import { light1, maxAbsDiff, onPot, onSwitch, pots, switches } from './bindable-harness.ts';

const log = (s: string) => console.log(s);

describe('util.pan: Invert Left / Invert Right on a switch or a pot', () => {
  const panPatch = (params: Record<string, ParamBinding>): PatchGraph =>
    patch(
      [
        ['in', 'io.input'],
        ['b', 'util.pan', params],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.in'],
        ['b.l', 'out.l'],
        ['b.r', 'out.r'],
      ],
    );
  const go = (params: Record<string, ParamBinding>, controls = pots()) =>
    run(panPatch(params), { n: 2400, left: sine(440, 0.5), controls });

  it.each([
    ['fixed pan 30%', c(30)],
    ['pan on pot 2', onPot(1, -100, 100)],
  ] as const)('%s: switch off = normal, on = inverted, the same as the fixed setting', (_, pan) => {
    for (const on of [false, true]) {
      const bound = go({ pan, invertL: onSwitch(0, 0, 1), invertR: onSwitch(1, 1, 0) }, [
        { at: 0, set: { switches: [on, on, false, false, false], pots: [0, 0.7, 0, 0, 0, 0] } },
      ]);
      const fixed = go({ pan, invertL: c(on), invertR: c(!on) }, pots(0, 0.7));
      const d = Math.max(maxAbsDiff(bound.l, fixed.l), maxAbsDiff(bound.r, fixed.r));
      log(`util.pan ${_}, switches ${on ? 'on' : 'off'}: max diff ${d}`);
      // Exact, but for the last bit of the S.15 gain (+g and -g round differently in the assembler).
      expect(d).toBeLessThan(1e-4);
      expect(Math.max(...bound.l.map(Math.abs))).toBeGreaterThan(0.1);
    }
  });
  it('a pot: lower half normal, upper half inverted', () => {
    const l = (p: number) => go({ pan: c(0), invertL: onPot(0, 0, 1) }, pots(p)).l;
    const normal = go({ pan: c(0) }).l;
    expect(maxAbsDiff(l(0.2), normal)).toBeLessThan(1e-4); // the last bit of the S.15 gain, as above
    expect(
      maxAbsDiff(
        l(0.8),
        normal.map((v) => -v),
      ),
    ).toBeLessThan(1e-4);
  });
});

describe('control.lfo: Phase on a switch or a pot', () => {
  /** The LFO (0..1) read through a Mixer whose Wet is a steady 0.999 on In.r: Out.l = 0.999 x LFO. */
  const lfoOut = (waveform: ParamBinding, controls = pots()) =>
    run(
      patch(
        [
          ['in', 'io.input'],
          ['lfo', 'control.lfo', { rate: c(5), waveform }],
          ['m', 'util.mixer'],
          ['out', 'io.output'],
        ],
        [
          ['in.r', 'm.wet'],
          ['lfo.out', 'm.mix'],
          ['m.out', 'out.l'],
        ],
      ),
      { n: 4800, right: () => 0.999, controls },
    ).l;
  it('switch off = sine, on = cosine; pot halves the same, all bit-exact', () => {
    const sine0 = lfoOut(c('sine'));
    const cos0 = lfoOut(c('cosine'));
    log(`control.lfo first samples: sine ${sine0[1]!.toFixed(3)}, cosine ${cos0[1]!.toFixed(3)}`);
    expect(sine0[1]).toBeCloseTo(0.5, 1);
    expect(cos0[1]).toBeCloseTo(1, 1);
    expect(maxAbsDiff(lfoOut(onSwitch(0, 0, 1), switches(false)), sine0)).toBe(0);
    expect(maxAbsDiff(lfoOut(onSwitch(0, 0, 1), switches(true)), cos0)).toBe(0);
    expect(maxAbsDiff(lfoOut(onPot(0, 0, 1), pots(0.3)), sine0)).toBe(0);
    expect(maxAbsDiff(lfoOut(onPot(0, 0, 1), pots(0.7)), cos0)).toBe(0);
  });
});

describe('output.led: Mode and Turn-on point on a switch or a pot', () => {
  const ledPatch = (params: Record<string, ParamBinding>): PatchGraph =>
    patch(
      [
        ['in', 'io.input'],
        ['led', 'output.led', params],
        ['out', 'io.output'],
      ],
      [['in.l', 'out.l']],
    );
  const knob = onPot(0, 0, 100);
  it('Turn-on point on pot 2: the light follows pot 1 past the point the second pot sets', () => {
    const at = (p1: number, p2: number) =>
      light1(ledPatch({ signal: knob, threshold: onPot(1, 0, 100) }), 4, pots(p1, p2))[3];
    const table = [
      [0.3, 0.5],
      [0.6, 0.5],
      [0.6, 0.7],
      [0.8, 0.7],
    ].map(([a, b]) => at(a!, b!));
    log(`output.led signal/point 0.3/0.5, 0.6/0.5, 0.6/0.7, 0.8/0.7: ${table.join(', ')}`);
    expect(table).toEqual([false, true, false, true]);
  });
  it('Turn-on point on a switch (off = 20%, on = 80%) with the signal at 50%', () => {
    const at = (on: boolean) =>
      light1(ledPatch({ signal: c(50), threshold: onSwitch(0, 20, 80) }), 4, switches(on))[3];
    expect([at(false), at(true)]).toEqual([true, false]);
  });
  it('Mode on a switch: off follows the signal, on blinks with the tap tempo, as the fixed modes', () => {
    // Tap twice, 0.25 s apart, then watch for a second.
    const tap = (down: boolean): Partial<ControlState> => ({ tap: down });
    const taps = [
      { at: 100, set: tap(true) },
      { at: 200, set: tap(false) },
      { at: 100 + FS / 4, set: tap(true) },
      { at: 200 + FS / 4, set: tap(false) },
    ];
    const n = FS + FS / 2;
    const lfo: ParamBinding = {
      kind: 'lfo',
      shape: 'sine',
      rateHz: 3,
      min: 0,
      max: 100,
      curve: 'linear',
      smoothingMs: 0,
      invert: false,
    };
    for (const on of [false, true]) {
      const sw = [{ at: 0, set: { switches: [on, false, false, false, false] as ControlState['switches'] } }];
      const bound = light1(ledPatch({ signal: lfo, mode: onSwitch(0, 0, 1) }), n, [...sw, ...taps]);
      const fixed = light1(ledPatch({ signal: lfo, mode: c(on ? 'tap' : 'follow') }), n, taps);
      const diff = bound.filter((v, i) => v !== fixed[i]).length;
      log(`output.led mode switch ${on ? 'on (tap)' : 'off (follow)'}: ${diff} samples differ`);
      expect(diff).toBe(0);
    }
  });
});
