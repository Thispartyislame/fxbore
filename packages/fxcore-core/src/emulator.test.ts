/**
 * Emulator semantics against hand-computed expectations from IS v1.2 (no hardware captures exist, so
 * parity with the chip stays UNVERIFIED). Expected values use BigInt arithmetic, independent of the
 * emulator's own fixed-point helpers.
 */
import { describe, expect, it } from 'vitest';
import type { Emulator, ProgramImage } from '@fxstudio/contracts';
import { createEmulator, EmulatorUnsupportedError, mulFrac } from './emulator.ts';
import { toolchain } from './toolchain.ts';
import { fractionBits } from './asm/operands.ts';

const MAX = 0x7fffffff;
const MIN = -0x80000000;

function image(src: string): ProgramImage {
  const r = toolchain.assemble(src);
  if (!r.image) throw new Error(r.diagnostics.map((d) => `${d.line}: ${d.message}`).join('\n'));
  return r.image;
}

function emu(src: string): Emulator {
  const e = createEmulator(48000);
  e.load(image(src));
  return e;
}

/** Run `n` samples with constant (or per-sample) input; returns OUT0 and OUT1 as S.31 integers. */
function run(e: Emulator, n: number, input: (i: number) => [number, number] = () => [0, 0]) {
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  for (let i = 0; i < n; i++) [inL[i], inR[i]] = input(i) as [number, number];
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  e.process(inL, inR, outL, outR, n);
  return {
    l: [...outL].map((v) => Math.round(v * 2 ** 31)),
    r: [...outR].map((v) => Math.round(v * 2 ** 31)),
  };
}

/** Reference: floor(a * b / 2^31), saturated (IS v1.2 p.20-21). */
const refMul = (a: number, b: number) => {
  const p = (BigInt(a) * BigInt(b)) >> 31n;
  return Number(p > BigInt(MAX) ? BigInt(MAX) : p);
};
const satRef = (x: number) => Math.min(MAX, Math.max(MIN, x));

describe('emulator: fixed-point helpers', () => {
  it('mulFrac is exact against BigInt for edge and random values', () => {
    const vals = [0, 1, -1, MAX, MIN, 0x40000000, -0x40000000, 12345678, -98765432];
    let seed = 7;
    for (let i = 0; i < 200; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      vals.push(seed | 0);
    }
    for (const a of vals)
      for (const b of vals.slice(0, 40)) {
        expect(mulFrac(a, b)).toBe(Number((BigInt(a) * BigInt(b)) >> 31n));
      }
  });
});

describe('emulator: instructions (IS v1.2)', () => {
  const one = (body: string, presets = '') => {
    const e = emu(`${presets}\n${body}\n`);
    run(e, 1);
    return e;
  };

  it('ADDS/SUBS saturate, ADD/SUB/ADDI wrap (p.14-15)', () => {
    const pre = '.creg r0 0x7FFFFFF0\n.creg r1 0x00000020\n.creg r2 0x80000000';
    expect(one('adds r0, r1', pre).readRegister!('acc32')).toBe(MAX);
    expect(one('add r0, r1', pre).readRegister!('acc32')).toBe((0x7ffffff0 + 0x20) | 0);
    expect(one('subs r2, r1', pre).readRegister!('acc32')).toBe(MIN);
    expect(one('sub r2, r1', pre).readRegister!('acc32')).toBe((MIN - 0x20) | 0);
    expect(one('addi r1, -64', pre).readRegister!('acc32')).toBe(0x20 - 64);
  });

  it('ADDSI adds S.15 << 16 with saturation (p.15)', () => {
    const k = fractionBits(0.5, 15); // 0x3FFF (official conversion rule)
    expect(one('addsi r0, 0.5', '.creg r0 0').readRegister!('acc32')).toBe(k << 16);
    expect(one('addsi r0, 0.5', '.creg r0 0x7FFF0000').readRegister!('acc32')).toBe(MAX);
  });

  it('MULTRI / MULTRR keep the 32 MSBs; -1.0 * -1.0 saturates (p.20-21)', () => {
    const x = 0x3456789a;
    const k = fractionBits(-0.75, 15);
    const kSigned = (k << 16) | 0;
    expect(one('multri r0, -0.75', `.creg r0 ${x}`).readRegister!('acc32')).toBe(refMul(x, kSigned));
    expect(one('multrr r0, r1', `.creg r0 ${x}\n.creg r1 0x9ABCDEF0`).readRegister!('acc32')).toBe(
      refMul(x, 0x9abcdef0 | 0),
    );
    expect(one('multrr r0, r0', '.creg r0 0x80000000').readRegister!('acc32')).toBe(MAX);
    expect(one('multri r0, -1.0', '.creg r0 0x80000000').readRegister!('acc32')).toBe(MAX);
  });

  it('shifts: SL/SR logical, SRA arithmetic, SLS saturating (p.16-17)', () => {
    const pre = '.creg r0 0x40000001\n.creg r1 0xC0000000';
    expect(one('sl r0, 1', pre).readRegister!('acc32')).toBe((0x40000001 << 1) | 0);
    expect(one('sls r0, 1', pre).readRegister!('acc32')).toBe(MAX);
    expect(one('sls r1, 1', pre).readRegister!('acc32')).toBe(MIN);
    expect(one('sls r1, 2', pre).readRegister!('acc32')).toBe(MIN);
    expect(one('sr r1, 4', pre).readRegister!('acc32')).toBe(0x0c000000);
    expect(one('sra r1, 4', pre).readRegister!('acc32')).toBe(0xfc000000 | 0);
  });

  it('NEG and ABS saturate at -1.0; logic ops zero-extend Imm16 (pp.14, 21, 30-31)', () => {
    expect(one('neg r0', '.creg r0 0x80000000').readRegister!('acc32')).toBe(MAX);
    expect(one('abs r0', '.creg r0 -5').readRegister!('acc32')).toBe(5);
    expect(one('ori r0, 0xFFFF', '.creg r0 0x80000000').readRegister!('acc32')).toBe(0x8000ffff | 0);
    expect(one('andi r0, 0xFFFF', '.creg r0 -1').readRegister!('acc32')).toBe(0xffff);
    expect(one('xori r0, 0x00FF', '.creg r0 0x0F0F').readRegister!('acc32')).toBe(0x0ff0);
    expect(one('inv r0', '.creg r0 0').readRegister!('acc32')).toBe(-1);
    expect(one('wrdld r3, 0x1234').readRegister!('r3')).toBe(0x12340000);
  });

  it('jumps skip forward by OFFSET instructions (pp.31-33)', () => {
    const e = one(
      'jgez r0, a\ncpy_cc r1, r0\na:\ncpy_cc r2, r0\njneg r0, b\ncpy_cc r3, r0\nb:\nori r0, 1',
      '.creg r0 7',
    );
    expect(e.readRegister!('r1')).toBe(0);
    expect(e.readRegister!('r2')).toBe(7);
    expect(e.readRegister!('r3')).toBe(7);
  });

  it('copies through MREGs, CPY_CMX indexes MREGs (p.23-24)', () => {
    const e = one('cpy_mc mr5, r0\ncpy_cmx r2, r1', '.creg r0 99\n.creg r1 6\n.mreg mr6 1234');
    expect(e.readRegister!('mr5')).toBe(99);
    expect(e.readRegister!('r2')).toBe(1234);
  });

  it('IN/OUT pass audio through as S.31', () => {
    const e = emu('cpy_cs r0, in0\ncpy_cs r1, in1\ncpy_sc out0, r1\ncpy_sc out1, r0\n');
    const o = run(e, 3, (i) => [0.25 * i, -0.5]);
    expect(o.l).toEqual([MIN / 2, MIN / 2, MIN / 2]);
    expect(o.r).toEqual([0, 0x20000000, 0x40000000]);
  });

  it('delay memory keeps the top 16 bits and moves with the address counter (IS p.27, p.50)', () => {
    // Read 3 samples back, then write the input at the head.
    const e = emu('.mem d 4\ncpy_cs r0, in0\nrddel r1, d+3\ncpy_sc out0, r1\nwrdel d, r0\n');
    const o = run(e, 6, (i) => [i === 1 ? 0.123456 : 0, 0]);
    const top16 = Math.round(0.123456 * 2 ** 31) >> 16;
    expect(o.l).toEqual([0, 0, 0, 0, top16 * 65536, 0]);
  });

  it('INTERP interpolates between two delay words with CREG15:0 as fraction (p.38)', () => {
    // delay: write a ramp; read at offset 2 with fraction 0.25 (0x4000 / 0x10000).
    const src =
      '.mem d 8\ncpy_cs r0, in0\nwrdld r1, 2\nori r1, 0x4000\ncpy_cc r1, acc32\ninterp r1, d\ncpy_sc out0, acc32\nwrdel d, r0\n';
    const e = emu(src);
    const vals = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
    const o = run(e, 6, (i) => [vals[i] as number, 0]);
    const w = (v: number) => (Math.round(Math.fround(v) * 2 ** 31) >> 16) * 65536;
    // At sample n: [b] = sample n-2, [b+1] = sample n-3.
    const n = 5;
    const s0 = w(vals[n - 2] as number);
    const s1 = w(vals[n - 3] as number);
    expect(o.l[n]).toBe(satRef(Number((BigInt(s1 - s0) * BigInt(0x4000 * 32768)) >> 31n) + s0));
  });

  it('SET drives the user outputs from a register bit (p.38)', () => {
    const e = one('set user1|4, r0\nset user0|0, r0', '.creg r0 0x10');
    expect(e.userOutputs()).toEqual([false, true]);
  });

  it('LFO SFRs follow LFOn_F = (2^31-1) * 2*pi*F/Fs (DS_V1 p.13): zero crossings at Fs/F', () => {
    const f = 100;
    const e = emu(
      `.sreg lfo0_f ${(2 * Math.PI * f) / 48000}\ncpy_cs r0, lfo0_s\ncpy_sc out0, r0\ncpy_cs r0, lfo0_c\ncpy_sc out1, r0\n`,
    );
    const first = run(e, 1);
    expect(first.l[0]).toBe(0); // sin(0)
    expect(e.readRegister!('r0')).toBe(MAX); // cos(0); OUT1 goes through a float32
    const o = { l: [0, ...run(e, 959).l] };
    const crossings = o.l.flatMap((v, i) => (i > 0 && (o.l[i - 1] as number) < 0 && v >= 0 ? [i] : []));
    // One period = 480 samples; the preset truncates the coefficient a little, so the crossing can land one later.
    expect(crossings).toHaveLength(1);
    expect([480, 481]).toContain(crossings[0]);
  });

  it('pots read as 12 bits in 30..19 and smooth with smth += (raw - smth) >> K (DS_V1 p.21-22)', () => {
    const e = emu(
      '.sreg pot0_k 2\ncpy_cs r0, pot0\ncpy_sc out0, r0\ncpy_cs r0, pot0_smth\ncpy_sc out1, r0\n',
    );
    e.setControls({
      pots: [1, 0, 0, 0, 0, 0],
      switches: [false, false, false, false, false],
      tap: false,
      enabled: true,
    });
    const o = run(e, 3);
    const raw = 4095 * 2 ** 19;
    expect(o.l).toEqual([raw, raw, raw]);
    let s = 0;
    const want = [0, 0, 0].map(() => (s += Math.floor((raw - s) / 4)));
    expect(o.r).toEqual(want);
  });

  it('tap tempo counts samples between presses (IS p.48)', () => {
    const e = emu('cpy_cs r0, taptempo\ncpy_sc out0, r0\n');
    const ctl = (tap: boolean) =>
      e.setControls({
        pots: [0, 0, 0, 0, 0, 0],
        switches: [false, false, false, false, false],
        tap,
        enabled: true,
      });
    ctl(true);
    run(e, 2);
    ctl(false);
    run(e, 98);
    ctl(true);
    const o = run(e, 1);
    expect(o.l[0]).toBe(100);
  });

  it('a reload starts the smoothed pot at the pot reading, so a pot-driven setting does not dip', () => {
    const src = '.sreg pot0_k 4\ncpy_cs r0, pot0_smth\ncpy_sc out0, r0\n';
    const e = createEmulator(48000);
    e.setControls({
      pots: [1, 0, 0, 0, 0, 0],
      switches: [false, false, false, false, false],
      tap: false,
      enabled: true,
    });
    e.load(image(src));
    const raw = 4095 * 2 ** 19;
    expect(run(e, 3).l).toEqual([raw, raw, raw]);
    e.load(image(src)); // an edit in the app reloads the program
    expect(run(e, 3).l).toEqual([raw, raw, raw]);
  });

  it('keeps a tapped tempo across reloads, but a fresh emulator starts from the header', () => {
    const src = '.sreg taptempo 480\ncpy_cs r0, taptempo\ncpy_sc out0, r0\n';
    const e = emu(src);
    const ctl = (tap: boolean) =>
      e.setControls({
        pots: [0, 0, 0, 0, 0, 0],
        switches: [false, false, false, false, false],
        tap,
        enabled: true,
      });
    expect(run(e, 1).l[0]).toBe(480);
    ctl(true);
    run(e, 2);
    ctl(false);
    run(e, 298);
    ctl(true);
    expect(run(e, 1).l[0]).toBe(300);
    ctl(false);
    e.load(image(src));
    expect(run(e, 1).l[0]).toBe(300);
    // A program that can't count that far (MAXTEMPO below the tapped period) uses its own header value.
    e.load(image('.sreg maxtempo 200\n.sreg taptempo 100\ncpy_cs r0, taptempo\ncpy_sc out0, r0\n'));
    expect(run(e, 1).l[0]).toBe(100);
    expect(run(emu(src), 1).l[0]).toBe(480);
  });

  it('refuses programs it cannot run yet, with a clear error', () => {
    const e = createEmulator(48000);
    const pitch = image('.mem pd 1024\npitch rmp0|l1024|xf0, pd\n');
    expect(() => e.load(pitch)).toThrow(EmulatorUnsupportedError);
    expect(() => e.load(pitch)).toThrow(/PITCH.*application note/);
  });
});
