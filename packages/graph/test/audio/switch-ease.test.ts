/**
 * ADR-030: a setting that follows a switch must not click. Number settings read the switch through a 5 ms ease;
 * choices fade their block out, change, and fade back in. Measured on the real lower -> compile -> assemble ->
 * emulator path (harness.ts).
 *
 * Click metric (as ADR-028 and the 2026-12-10 bug hunt): the largest second difference |x[n] - 2x[n-1] + x[n-2]|
 * in the 50 ms after a switch moves, divided by the largest one in the steady 50 ms before each switch (the larger
 * of the two steady states). 1x means the switch adds nothing a steady note doesn't already have.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ParamBinding, PatchGraph } from '@fxstudio/contracts';
import { BLOCKS } from '@fxstudio/blocks';
import { FIRST_SAMPLE_SYM, loadProjectWithInfo, lower, SWITCH_EASE_MS } from '../../src/index.ts';
import { c, chain, FS, gainDb, patch, rms, run, sine } from './harness.ts';

const sw = (off: number, on: number): ParamBinding => ({ kind: 'switch', index: 0, off, on });
const ON = [true, false, false, false, false];
const OFF = [false, false, false, false, false];
const W = 2400;

const d2 = (xs: number[], a: number, b: number): number => {
  let m = 0;
  for (let i = Math.max(2, a); i < b; i++) m = Math.max(m, Math.abs(xs[i]! - 2 * xs[i - 1]! + xs[i - 2]!));
  return m;
};

/** Mixer with the input as Dry and the input at -6 dB as Wet. */
const mixer = (params: Record<string, ParamBinding>): PatchGraph =>
  patch(
    [
      ['in', 'io.input'],
      ['w', 'util.gain', { amount: c(-6) }],
      ['b', 'util.mixer', params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.dry'],
      ['in.l', 'w.in'],
      ['w.out', 'b.wet'],
      ['b.out', 'out.l'],
    ],
  );

/** Switch 1 on at 0.5 s and off at 1.0 s, on a held 220 Hz note at 0.3. Returns [up, down] click ratios. */
function clicks(g: PatchGraph): [number, number] {
  const up = FS / 2;
  const dn = FS;
  const { l } = run(g, {
    n: Math.round(FS * 1.1),
    left: sine(220, 0.3),
    controls: [
      { at: up, set: { switches: ON as never } },
      { at: dn, set: { switches: OFF as never } },
    ],
  });
  const base = Math.max(d2(l, up - W, up), d2(l, dn - W, dn));
  return [d2(l, up, up + W) / base, d2(l, dn, dn + W) / base];
}

// Before ADR-030 (same metric): 30, 17, 17, 792, 856, 151, 245, 753, 477, 90, 145, 22, 26, 35 (up) and
// 426, 265, 165, 13, 10 for the choices.
const NUMBERS: Array<[string, string, Record<string, ParamBinding>]> = [
  ['util.gain amount -12 -> +6 dB', 'util.gain', { amount: sw(-12, 6) }],
  ['util.mixer mix 0 -> 100', 'util.mixer', { mix: sw(0, 100) }],
  ['mod.tremolo depth 0 -> 100', 'mod.tremolo', { depth: sw(0, 100) }],
  ['mod.chorus mix 0 -> 100', 'mod.chorus', { mix: sw(0, 100) }],
  ['mod.phaser mix 0 -> 100', 'mod.phaser', { mix: sw(0, 100) }],
  ['mod.flanger mix 0 -> 100', 'mod.flanger', { mix: sw(0, 100) }],
  ['time.reverb mix 0 -> 100', 'time.reverb', { mix: sw(0, 100) }],
  ['filter.shelf gain -12 -> +12', 'filter.shelf', { gain: sw(-12, 12) }],
  ['filter.tilt -100 -> +100', 'filter.tilt', { tilt: sw(-100, 100) }],
  ['filter.onepole freq 200 -> 5k', 'filter.onepole', { freq: sw(200, 5000) }],
  ['filter.svf freq 200 -> 3k', 'filter.svf', { freq: sw(200, 3000) }],
  ['dyn.drive level -24 -> -6', 'dyn.drive', { level: sw(-24, -6) }],
  ['dyn.compressor makeup 0 -> 12', 'dyn.compressor', { makeup: sw(0, 12) }],
];
const CHOICES: Array<[string, string, Record<string, ParamBinding>]> = [
  ['filter.svf type LP -> HP', 'filter.svf', { mode: sw(0, 2) }],
  ['filter.onepole type LP -> HP', 'filter.onepole', { mode: sw(0, 1) }],
  ['mod.phaser stages 4 -> 8', 'mod.phaser', { stages: sw(1, 3) }],
  ['time.multitap echoes 2 -> 4', 'time.multitap', { taps: sw(0, 2) }],
  ['mod.tremolo shape sine -> square', 'mod.tremolo', { shape: sw(0, 1) }],
];

describe('settings on a switch do not click (ADR-030)', () => {
  it.each(NUMBERS)('%s: at most 4x the steady note', (_, type, params) => {
    const [up, down] = clicks(type === 'util.mixer' ? mixer(params) : chain(type, params));
    console.log(`switch ${_}: ${up.toFixed(1)}x / ${down.toFixed(1)}x`);
    expect(Math.max(up, down)).toBeLessThan(4);
  });

  it.each(CHOICES)('%s: fades out and in, at most 3x', (_, type, params) => {
    const [up, down] = clicks(chain(type, params));
    console.log(`switch ${_}: ${up.toFixed(1)}x / ${down.toFixed(1)}x`);
    expect(Math.max(up, down)).toBeLessThan(3);
  });

  it('a choice on a switch really changes: SVF low-pass -> high-pass on a 100 Hz note', () => {
    const g = chain('filter.svf', { mode: sw(0, 2), freq: c(1000) });
    const n = FS / 2;
    const off = run(g, { n, left: sine(100, 0.3) });
    const on = run(g, { n, left: sine(100, 0.3), controls: [{ at: 0, set: { switches: ON as never } }] });
    const lpDb = 20 * Math.log10(rms(off.l.slice(n / 2)) / (0.3 / Math.SQRT2));
    const hpDb = 20 * Math.log10(rms(on.l.slice(n / 2)) / (0.3 / Math.SQRT2));
    expect(Math.abs(lpDb)).toBeLessThan(0.5);
    expect(hpDb).toBeLessThan(-30);
  });

  it('the phaser speed range changes at once, without a fade (no dip in the sound)', () => {
    const g = chain('mod.phaser', { range: sw(0, 1), mix: c(0) });
    const { ir } = lower(g, BLOCKS);
    expect(ir.instances.some((i) => i.resources.some((r) => r.sym.includes('::fade.')))).toBe(false);
  });

  it('a Toggle Switch block wired to a Mixer flips smoothly at each press', () => {
    const g = patch(
      [
        ['in', 'io.input'],
        ['w', 'util.gain', { amount: c(-6) }],
        ['s', 'control.switch', { mode: c('toggle') }],
        ['b', 'util.mixer'],
        ['out', 'io.output'],
      ],
      [
        ['in.l', 'b.dry'],
        ['in.l', 'w.in'],
        ['w.out', 'b.wet'],
        ['s.out', 'b.mix'],
        ['b.out', 'out.l'],
      ],
    );
    const press = FS / 2;
    const { l } = run(g, {
      n: FS,
      left: sine(220, 0.3),
      controls: [
        { at: press, set: { switches: ON as never } },
        { at: press + 2400, set: { switches: OFF as never } },
      ],
    });
    const ratio = d2(l, press, press + W) / d2(l, press - W, press);
    console.log(`toggle block -> mixer mix: ${ratio.toFixed(2)}x`);
    expect(ratio).toBeLessThan(2);
    // Still toggled on (wet, -6 dB) long after the press was released.
    expect(Math.abs(20 * Math.log10(rms(l.slice(FS - 4800)) / (0.3 / Math.SQRT2)) + 6)).toBeLessThan(0.1);
  });

  it(`the ease takes ${SWITCH_EASE_MS} ms (10-90 %)`, () => {
    // Mixer Mix is linear in the control: Dry 0.5 and Wet 0.25 (-6 dB) of a constant input.
    const g = mixer({ mix: sw(0, 100) });
    const at = 4800;
    const { l } = run(g, { n: 9600, left: () => 0.5, controls: [{ at, set: { switches: ON as never } }] });
    const lo = l[at - 1]!;
    const hi = l[9599]!;
    const cross = (f: number) => l.findIndex((x, i) => i >= at && x <= lo + f * (hi - lo));
    const ms = ((cross(0.9) - cross(0.1)) / FS) * 1000;
    console.log(`switch ease 10-90 %: ${ms.toFixed(2)} ms`);
    expect(Math.abs(ms - SWITCH_EASE_MS)).toBeLessThan(0.1);
  });

  it('a program loaded with the switch already on starts on, with no glide', () => {
    const g = chain('util.gain', { amount: sw(-20, 0) });
    const { l } = run(g, { n: 480, left: () => 0.5, controls: [{ at: 0, set: { switches: ON as never } }] });
    expect(Math.abs(l[0]! - 0.5)).toBeLessThan(1e-3); // 0 dB on a bound gain is 0.99997 (BOUND_GAIN_CAPPED)
    const choice = chain('filter.svf', { mode: sw(0, 2), freq: c(1000) });
    const off = run(choice, {
      n: 480,
      left: sine(5000, 0.3),
      controls: [{ at: 0, set: { switches: ON as never } }],
    });
    // High-pass from the first sample: a 5 kHz note passes at once (a fade would start near silence).
    expect(Math.max(...off.l.slice(0, 20).map(Math.abs))).toBeGreaterThan(0.2);
  });

  it('a switch binding adds the first-sample flag, preset to all ones', () => {
    const asm = (g: PatchGraph) =>
      lower(g, BLOCKS).ir.instances.reduce((n, i) => n + i.code.filter((l) => 'op' in l).length, 0);
    const fixed = asm(chain('util.gain', { amount: c(-6) }));
    const bound = asm(chain('util.gain', { amount: sw(-12, 0) }));
    const { ir } = lower(chain('util.gain', { amount: sw(-12, 0) }), BLOCKS);
    expect(ir.presets.find((p) => p.sym === FIRST_SAMPLE_SYM)).toEqual({
      sym: FIRST_SAMPLE_SYM,
      value: -1,
      format: 'int',
    });
    console.log(`util.gain: constant ${fixed} instructions, on a switch ${bound}`);
    expect(bound).toBeGreaterThan(fixed);
  });

  it('a held note through a switch-driven gain keeps its level once settled (on: 0 dB)', () => {
    const g = chain('util.gain', { amount: sw(-20, 0) });
    const n = 9600;
    const { l } = run(g, {
      n,
      left: sine(220, 0.5),
      controls: [{ at: 100, set: { switches: ON as never } }],
    });
    expect(Math.abs(20 * Math.log10(rms(l.slice(4800)) / (0.5 / Math.SQRT2)))).toBeLessThan(0.01);
    expect(gainDb(g, 220)).toBeLessThan(-19.9); // off: -20 dB
  });
});

describe('Awkward Teen Phase recipe: switches 1 and 3 do not click (ADR-030)', () => {
  const file = fileURLToPath(
    new URL('../../../../content/recipes/awkward-teen-phase.fxstudio', import.meta.url),
  );
  const g = loadProjectWithInfo(readFileSync(file, 'utf8'), BLOCKS).project.patch;
  // Before: Switch 1 up to 1149x with Pot 4 (depth) full, 574x at half; Switch 3 15-440x (same metric).
  it.each([
    [1, 1],
    [1, 0.5],
    [3, 1],
  ])('Switch %i, Pot 4 at %f: at most 3x wherever the tremolo is', (n, pot4) => {
    const rows: string[] = [];
    for (const ms of [0, 63, 146, 229]) {
      const at = Math.round(FS * (0.5 + ms / 1000));
      const s = [...OFF];
      s[n - 1] = true;
      const { l } = run(g, {
        n: at + 4800,
        left: sine(220, 0.3),
        controls: [
          { at: 0, set: { pots: [0.3, 0.6, 0.3, pot4, 0.3, 0] as never } },
          { at, set: { switches: s as never } },
        ],
      });
      const r = d2(l, at, at + W) / d2(l, at - W, at);
      rows.push(r.toFixed(1));
      expect(r, `+${ms} ms`).toBeLessThan(3);
    }
    console.log(`Awkward Teen Phase Switch ${n}, Pot 4 ${pot4}: ${rows.join(', ')}x`);
  });
});
