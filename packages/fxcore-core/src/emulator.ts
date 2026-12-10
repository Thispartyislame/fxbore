/**
 * Functional FXCore emulator: runs an assembled ProgramImage once per sample.
 *
 * Instruction semantics follow "FX Core Instruction Set" v1.2 (IS) and the datasheet DS_V1, page by page
 * below. It is *functional*, not cycle-accurate: instruction clock costs are in no document (ADR-008).
 * Nothing here has been compared with hardware or the official simulator yet (no captures exist), so
 * emulator parity is UNVERIFIED as a whole. Choices the documents do not settle are marked UNVERIFIED:
 * - multiply results keep the 32 MSBs of the product, i.e. floor(X * Y / 2^31) (IS p.20-21 say "32 MSBs";
 *   whether the hardware rounds is UNVERIFIED);
 * - ABS of -1.0 saturates to 0x7FFFFFFF (IS p.14 does not say);
 * - LFOs: sin/cos of a phase that advances by LFOn_F / (2^31 - 1) radians per sample (DS_V1 p.13 formula),
 *   starting at phase 0 (sin = 0, cos = +1); the SFRs are updated before each sample's program run (DS_V1
 *   p.14 says only that they are constant during the program). The hardware oscillator is UNVERIFIED;
 * - CHR: address = head + depth * (LFO + 1) / 2 (DS_V1 p.14, IS p.37), linear interpolation between the two
 *   neighbouring words (UNVERIFIED); NEG uses -LFO;
 * - RAMPn_R is a 32-bit accumulator that adds RAMPn_F each sample (UNVERIFIED);
 * - SWITCH SWnDB reads 1 while switch n is pressed and ENABLEDB reads 1 while the effect is enabled; PIN SWn
 *   reads 0 while pressed (pull-up, DS_V1 p.19). Polarities of SWnDB and ENABLEDB are UNVERIFIED; no debounce;
 * - TAPTEMPO: samples between the last two tap presses; a gap longer than MAXTEMPO restarts (IS p.48); no
 *   debounce; FLAGS TAPDB = 0 while pressed (IS p.10);
 * - FLAGS overflow/clip bits, SAMPLECNT, NOISE and BOOTSTAT read 0 (not modelled);
 * - 64-bit MAC group (IS pp.18-20, 26, 28; DS_V1 p.10): exact, see `mac()`. ACC64 keeps its value between
 *   samples and is 0 after a load (both UNVERIFIED); SAT64 shifts only ACC64[63:32] (literal reading of p.28);
 * - LOG2/EXP2 (IS p.21): exact mathematical functions, truncated; see emu/log2exp2.ts for what is UNVERIFIED;
 * - all-pass pairs APA/APB, APRA/APRB, APRRA/APRRB, APMA/APMB (IS pp.35-37): literal formulas; the add is
 *   saturated and the 2's complement of -1.0 saturates (both UNVERIFIED).
 * Not supported (load() throws EmulatorUnsupportedError): PITCH, whose behaviour is only in an application
 * note we do not have (IS p.37).
 */
import type { ControlState, Emulator, ProgramImage } from '@fxstudio/contracts';
import { SFR_DEFAULTS } from './hex/image.ts';
import { lookupOpcode } from './isa/table.ts';
import { exp2S31, log2S526 } from './emu/log2exp2.ts';

export class EmulatorUnsupportedError extends Error {
  constructor(what: string) {
    super(`FXCore emulator: ${what} is not supported yet.`);
    this.name = 'EmulatorUnsupportedError';
  }
}

/** @deprecated kept for older callers; the emulator is available now. */
export const EmulatorUnavailableError = EmulatorUnsupportedError;

const MAX = 0x7fffffff;
const MIN = -0x80000000;
const TWO31 = 2147483648;
const DELAY_MASK = 0x7fff; // 32768 words (IS v1.2 p.9)

const sat = (x: number): number => (x > MAX ? MAX : x < MIN ? MIN : x);

/** floor(a * b / 2^31) for 32/33-bit integers a and 32-bit b, exact (no 2^53 rounding). */
export function mulFrac(a: number, b: number): number {
  const bh = Math.floor(b / 65536);
  const bl = b - bh * 65536;
  const hi = a * bh; // |hi| < 2^49
  const lo = a * bl; // |lo| < 2^49
  const loHigh = Math.floor(lo / 65536);
  const t = hi + loHigh; // product = t * 2^16 + (lo - loHigh * 2^16)
  return Math.floor(t / 32768) + 0; // + 0 turns -0 into 0
}

// Opcode bytes (IS v1.2 Encoding lines; see isa/table.ts).
const Op = {
  ABS: 0x00,
  ADDI: 0x04,
  ADD: 0x06,
  ADDS: 0x08,
  ADDSI: 0x0a,
  SUB: 0x0c,
  SUBS: 0x0e,
  SL: 0x10,
  SLR: 0x12,
  SLS: 0x14,
  SLSR: 0x16,
  SR: 0x18,
  SRR: 0x1a,
  SRA: 0x1c,
  SRAR: 0x1e,
  MULTRR: 0x30,
  MULTRI: 0x32,
  NEG: 0x34,
  CLRACC64: 0x02,
  MACRR: 0x20,
  MACRI: 0x22,
  MACRD: 0x24,
  MACID: 0x26,
  MACHRR: 0x28,
  MACHRI: 0x2a,
  MACHRD: 0x2c,
  MACHID: 0x2e,
  LOG2: 0x36,
  EXP2: 0x38,
  RDACC64U: 0x80,
  RDACC64L: 0x82,
  LDACC64U: 0x84,
  LDACC64L: 0x86,
  SAT64: 0x94,
  APA: 0xc0,
  APB: 0xc2,
  APRA: 0xc4,
  APRB: 0xc6,
  APRRA: 0xc8,
  APRRB: 0xca,
  APMA: 0xcc,
  APMB: 0xce,
  CPY_CC: 0x60,
  CPY_CM: 0x62,
  CPY_CS: 0x64,
  CPY_MC: 0x66,
  CPY_SC: 0x68,
  CPY_CMX: 0x6a,
  RDDEL: 0x88,
  WRDEL: 0x8a,
  RDDELX: 0x8c,
  WRDELX: 0x8e,
  RDDIRX: 0x90,
  WRDIRX: 0x92,
  WRDLD: 0x96,
  INV: 0xa0,
  OR: 0xa2,
  ORI: 0xa4,
  AND: 0xa6,
  ANDI: 0xa8,
  XOR: 0xaa,
  XORI: 0xac,
  JGEZ: 0xae,
  JNEG: 0xb0,
  JNZ: 0xb2,
  JZ: 0xb4,
  JZC: 0xb6,
  JMP: 0xb8,
  CHR: 0xd0,
  SET: 0xd4,
  INTERP: 0xd6,
} as const;

const SUPPORTED = new Set<number>(Object.values(Op));

/** Instructions the emulator refuses, and why (EmulatorUnsupportedError names the reason). */
const REFUSED: Readonly<Record<number, string>> = {
  0xd2:
    'PITCH (IS v1.2 p.37 leaves its block addressing, ramp use and crossfade shapes to the application note ' +
    '"Pitch Shifting in FXCore", which we do not have; emulating it would mean guessing)',
};

// SFR numbers (IS v1.2 pp.40-41, DS_V1).
const SFR_OUT0 = 4;
const SFR_PIN = 8;
const SFR_SWITCH = 9;
const SFR_POT_K = 10;
const SFR_POT = 16;
const SFR_POT_SMTH = 22;
const SFR_LFO_F = 28;
const SFR_RAMP_F = 32;
const SFR_LFO_SC = 34;
const SFR_RAMP_R = 42;
const SFR_MAXTEMPO = 44;
const SFR_TAPTEMPO = 45;

const ACC = 16;
const FLAGS = 17;

export class FxCoreEmulator implements Emulator {
  readonly sampleRate: number;
  private ops = new Uint8Array(0);
  private rf = new Uint8Array(0);
  private mf = new Uint16Array(0);
  private count = 0;
  private presets: ProgramImage['presets'] = [];

  private readonly regs = new Int32Array(18);
  /** ACC64 as a signed high word and an unsigned low word (IS v1.2 p.9, pp.18-20, p.26, p.28). */
  private accHi = 0;
  private accLo = 0;
  private readonly mregs = new Int32Array(128);
  private readonly delay = new Int16Array(DELAY_MASK + 1);
  private counter = 0;
  private readonly inputs = new Int32Array(4);
  private readonly outputs = new Int32Array(4);
  private readonly potK = new Int32Array(6);
  private readonly potRaw = new Int32Array(6);
  private readonly potSmth = new Float64Array(6);
  private readonly lfoF = new Int32Array(4);
  private readonly lfoPhase = new Float64Array(4);
  private readonly lfoS = new Int32Array(4);
  private readonly lfoC = new Int32Array(4);
  /** Which LFO outputs the loaded program can read (CPY_CS of LFOn_S/_C, CHR); others are not computed. */
  private readonly needSin = new Uint8Array(4);
  private readonly needCos = new Uint8Array(4);
  private readonly rampF = new Int32Array(2);
  private readonly rampR = new Int32Array(2);
  private maxTempo = 0;
  private tapTempo = 0;
  /**
   * The last period measured from two taps on this emulator, kept when a program is (re)loaded, so an edit in
   * the app (which reloads the program) doesn't throw away the user's tapped tempo. null = never tapped.
   */
  private tapped: number | null = null;
  private tapCount = 0;
  private tapArmed = false;
  private sw = 0;
  private pin = 0;
  private flags = 0;
  private prevSw = 0;
  private prevTap = false;
  private user = [false, false] as [boolean, boolean];
  private controls: ControlState = {
    pots: [0, 0, 0, 0, 0, 0],
    switches: [false, false, false, false, false],
    tap: false,
    enabled: true,
  };

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.reset();
  }

  load(image: ProgramImage): void {
    const n = image.instructions.length;
    const ops = new Uint8Array(n);
    const rf = new Uint8Array(n);
    const mf = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      const w = (image.instructions[i] as number) >>> 0;
      const op = w >>> 24;
      if (!SUPPORTED.has(op)) {
        const name = REFUSED[op] ?? lookupOpcode(op)?.mnemonic.toUpperCase() ?? `opcode 0x${op.toString(16)}`;
        throw new EmulatorUnsupportedError(`${name} (instruction ${i})`);
      }
      ops[i] = op;
      rf[i] = (w >>> 16) & 0xff;
      mf[i] = w & 0xffff;
    }
    // LFO outputs are pure functions of the phase, so skipping the ones no instruction reads changes nothing.
    this.needSin.fill(0);
    this.needCos.fill(0);
    for (let i = 0; i < n; i++) {
      const sfr = (mf[i] as number) & 0x3f;
      if (ops[i] === Op.CPY_CS && sfr >= SFR_LFO_SC && sfr < SFR_LFO_SC + 8) {
        const k = (sfr - SFR_LFO_SC) >> 1;
        if ((sfr - SFR_LFO_SC) & 1) this.needCos[k] = 1;
        else this.needSin[k] = 1;
      } else if (ops[i] === Op.CHR) {
        const R = rf[i] as number;
        if (R & 1) this.needCos[(R >> 1) & 3] = 1;
        else this.needSin[(R >> 1) & 3] = 1;
      }
    }
    this.ops = ops;
    this.rf = rf;
    this.mf = mf;
    this.count = n;
    this.presets = image.presets.map((p) => ({ ...p }));
    this.reset();
  }

  /** Program (re)load state: delay memory cleared, presets loaded (DS_V1 p.7), ACC32 = 0 (IS v1.2 p.40). */
  reset(): void {
    this.regs.fill(0);
    this.accHi = 0; // UNVERIFIED: ACC64 after a program load (IS v1.2 says only that ACC32 = 0, p.40)
    this.accLo = 0;
    this.mregs.fill(0);
    this.delay.fill(0);
    this.counter = 0;
    this.outputs.fill(0);
    this.lfoPhase.fill(0);
    this.rampR.fill(0);
    this.user = [false, false];
    const sfr: Record<string, number> = { ...SFR_DEFAULTS };
    for (const p of this.presets) {
      const t = p.target.toLowerCase();
      const raw = p.raw | 0;
      if (/^r\d+$/.test(t)) this.regs[Number(t.slice(1))] = raw;
      else if (/^mr\d+$/.test(t)) this.mregs[Number(t.slice(2))] = raw;
      else sfr[t] = p.raw >>> 0;
    }
    for (let i = 0; i < 6; i++) this.potK[i] = (sfr[`pot${i}_k`] ?? 10) & 0x1f;
    for (let i = 0; i < 4; i++) this.lfoF[i] = (sfr[`lfo${i}_f`] ?? 0) | 0;
    for (let i = 0; i < 2; i++) this.rampF[i] = (sfr[`ramp${i}_f`] ?? 0) | 0;
    this.maxTempo = (sfr['maxtempo'] ?? 0) | 0;
    // A tempo tapped on this emulator survives a reload (the app reloads after every edit), as long as the new
    // program can still count that far. A fresh emulator starts from the header value.
    // UNVERIFIED: what TAPTEMPO holds on the chip after power-on or a program change (DS_V1/IS v1.2 don't say).
    const tapped = this.tapped;
    this.tapTempo = tapped !== null && tapped <= this.maxTempo ? tapped : (sfr['taptempo'] ?? 0) | 0;
    this.tapCount = 0;
    this.tapArmed = false;
    this.prevSw = 0;
    this.prevTap = false;
    this.setControls(this.controls);
    // The smoothed pot starts at the pot's current reading, so a reload doesn't dip a pot-driven setting while
    // the filter climbs from 0. UNVERIFIED: POTn_SMTH's value on the chip right after power-on or a program
    // load (DS_V1 p.22 gives only the per-sample update).
    for (let i = 0; i < 6; i++) this.potSmth[i] = this.potRaw[i] as number;
  }

  setControls(c: ControlState): void {
    this.controls = { ...c, pots: [...c.pots], switches: [...c.switches] };
    for (let i = 0; i < 6; i++) {
      const p = Math.min(1, Math.max(0, c.pots[i] ?? 0));
      this.potRaw[i] = Math.round(p * 4095) * 2 ** 19; // 12 bits in 30..19 (DS_V1 p.21)
    }
  }

  userOutputs(): [boolean, boolean] {
    return [this.user[0], this.user[1]];
  }

  readRegister(name: string): number {
    const n = name.toLowerCase();
    if (n === 'acc32') return this.regs[ACC] as number;
    if (n === 'flags') return this.regs[FLAGS] as number;
    if (n === 'acc64u') return this.accHi;
    if (n === 'acc64l') return this.accLo | 0;
    if (/^r\d+$/.test(n)) return this.regs[Number(n.slice(1))] ?? 0;
    if (/^mr\d+$/.test(n)) return this.mregs[Number(n.slice(2))] ?? 0;
    throw new RangeError(`readRegister: unknown register ${name}`);
  }

  process(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
  ): void {
    this.processRange(inL, inR, outL, outR, 0, frames);
  }

  /** Frames start .. end - 1 of the same arrays (no views, so no allocation per call). */
  processRange(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    start: number,
    end: number,
  ): void {
    for (let f = start; f < end; f++) {
      this.inputs[0] = toS31(inL[f] ?? 0);
      this.inputs[1] = toS31(inR[f] ?? 0);
      this.beginSample();
      this.run();
      outL[f] = (this.outputs[0] as number) / TWO31;
      outR[f] = (this.outputs[1] as number) / TWO31;
      this.counter = (this.counter - 1) & DELAY_MASK; // IS v1.2 p.50
    }
  }

  /** Update the per-sample SFRs before the program runs (DS_V1 p.14, p.19, p.22). */
  private beginSample(): void {
    for (let i = 0; i < 4; i++) {
      const w = (this.lfoF[i] as number) / MAX; // radians per sample (DS_V1 p.13)
      const ph = this.lfoPhase[i] as number;
      if (this.needSin[i]) this.lfoS[i] = sat(Math.round(Math.sin(ph) * MAX));
      if (this.needCos[i]) this.lfoC[i] = sat(Math.round(Math.cos(ph) * MAX));
      let next = ph + w;
      if (next > Math.PI) next -= 2 * Math.PI;
      else if (next < -Math.PI) next += 2 * Math.PI;
      this.lfoPhase[i] = next;
    }
    for (let i = 0; i < 2; i++) this.rampR[i] = ((this.rampR[i] as number) + (this.rampF[i] as number)) | 0;
    for (let i = 0; i < 6; i++) {
      // smth += (raw - smth) >> K, each sample (DS_V1 p.22)
      // raw and smth both lie in 0 .. 2^31 - 1, so the difference fits 32 bits and >> K is floor(d / 2^K).
      const s = this.potSmth[i] as number;
      this.potSmth[i] = s + (((this.potRaw[i] as number) - s) >> (this.potK[i] as number));
    }
    const c = this.controls;
    let db = 0;
    let pin = 0;
    for (let i = 0; i < 5; i++) {
      if (c.switches[i]) db |= 1 << i;
      else pin |= 1 << i;
    }
    if (c.enabled) pin |= 1 << 5;
    if (!c.tap) pin |= 1 << 6;
    const pressed = db & ~this.prevSw & 0x1f;
    const released = this.prevSw & ~db & 0x1f;
    this.prevSw = db;
    this.sw = db | (released << 5) | (pressed << 10) | (c.enabled ? 1 << 15 : 0);
    this.pin = pin;
    // Tap tempo (IS v1.2 p.48).
    let flags = c.tap ? 0 : 1; // TAPDB: 0 if pressed (IS v1.2 p.10)
    const tapPress = c.tap && !this.prevTap;
    if (tapPress) flags |= 1 << 1;
    if (!c.tap && this.prevTap) flags |= 1 << 2;
    this.prevTap = c.tap;
    if (this.tapArmed) this.tapCount++;
    if (this.tapArmed && this.tapCount > this.maxTempo) this.tapArmed = false;
    if (tapPress) {
      if (this.tapArmed) {
        this.tapTempo = this.tapCount;
        this.tapped = this.tapCount;
        flags |= 1 << 3; // NEWTT
        flags |= 1 << 5; // TB2nTB1: second tap
      }
      this.tapArmed = true;
      this.tapCount = 0;
    }
    this.flags = flags;
    this.regs[FLAGS] = flags;
  }

  private readSfr(n: number): number {
    if (n < 4) return this.inputs[n] as number;
    if (n === SFR_PIN) return this.pin;
    if (n === SFR_SWITCH) return this.sw;
    if (n >= SFR_POT_K && n < SFR_POT_K + 6) return this.potK[n - SFR_POT_K] as number;
    if (n >= SFR_POT && n < SFR_POT + 6) return this.potRaw[n - SFR_POT] as number;
    if (n >= SFR_POT_SMTH && n < SFR_POT_SMTH + 6) return (this.potSmth[n - SFR_POT_SMTH] as number) | 0;
    if (n >= SFR_LFO_F && n < SFR_LFO_F + 4) return this.lfoF[n - SFR_LFO_F] as number;
    if (n === SFR_RAMP_F || n === SFR_RAMP_F + 1) return this.rampF[n - SFR_RAMP_F] as number;
    if (n >= SFR_LFO_SC && n < SFR_LFO_SC + 8) {
      const k = (n - SFR_LFO_SC) >> 1;
      return ((n - SFR_LFO_SC) & 1 ? this.lfoC[k] : this.lfoS[k]) as number;
    }
    if (n === SFR_RAMP_R || n === SFR_RAMP_R + 1) return this.rampR[n - SFR_RAMP_R] as number;
    if (n === SFR_MAXTEMPO) return this.maxTempo;
    if (n === SFR_TAPTEMPO) return this.tapTempo;
    return 0;
  }

  private writeSfr(n: number, v: number): void {
    if (n >= SFR_OUT0 && n < SFR_OUT0 + 4) this.outputs[n - SFR_OUT0] = v;
    else if (n >= SFR_POT_K && n < SFR_POT_K + 6) this.potK[n - SFR_POT_K] = v & 0x1f;
    else if (n >= SFR_LFO_F && n < SFR_LFO_F + 4) this.lfoF[n - SFR_LFO_F] = v;
    else if (n === SFR_RAMP_F || n === SFR_RAMP_F + 1) this.rampF[n - SFR_RAMP_F] = v;
    else if (n === SFR_MAXTEMPO) this.maxTempo = v;
  }

  /**
   * ACC64 = sat64(ACC64 + 2 * a * b) for 32-bit a, b (IS v1.2 pp.18-20, DS_V1 p.10): the S.31 x S.31 product
   * is an S.63 (or, with the 3-bit right shift of the MACH* operand, S3.60) value, one bit left of the raw
   * integer product. The sum is saturated once, as written ("ACC64 is saturated"); whether the hardware also
   * saturates the product of -1.0 * -1.0 before adding is UNVERIFIED. Exact in doubles: every partial value
   * stays below 2^53.
   */
  private mac(a: number, b: number): void {
    const ah = a >> 16;
    const al = a & 0xffff;
    const bh = b >> 16;
    const bl = b & 0xffff;
    const m = ah * bl + al * bh; // |m| < 2^32
    const mh = Math.floor(m / 65536);
    let lo = (m - mh * 65536) * 65536 + al * bl; // < 2^33
    let hi = ah * bh + mh;
    if (lo >= 4294967296) {
      lo -= 4294967296;
      hi += 1;
    }
    // x2 (S.63 alignment), then add ACC64.
    lo = lo * 2 + this.accLo;
    hi = hi * 2 + this.accHi;
    while (lo >= 4294967296) {
      lo -= 4294967296;
      hi += 1;
    }
    if (hi > MAX) {
      this.accHi = MAX;
      this.accLo = 0xffffffff;
    } else if (hi < MIN) {
      this.accHi = MIN;
      this.accLo = 0;
    } else {
      this.accHi = hi;
      this.accLo = lo;
    }
  }

  /** One pass of the program (the PC starts at 0 every sample, DS_V1 p.8). */
  private run(): void {
    const r = this.regs;
    const { ops, rf, mf, count, delay, mregs, counter } = this;
    for (let pc = 0; pc < count; pc++) {
      const op = ops[pc] as number;
      const R = rf[pc] as number;
      const M = mf[pc] as number;
      const x = r[R & 0x1f] as number; // CREG in the R field
      const y = r[M & 0x1f] as number; // CREG in the M field
      switch (op) {
        case Op.ABS:
          r[ACC] = sat(Math.abs(x));
          break;
        case Op.ADDI:
          r[ACC] = (x + ((M << 16) >> 16)) | 0; // sign-extended, modulo (p.14)
          break;
        case Op.ADD:
          r[ACC] = (x + y) | 0;
          break;
        case Op.ADDS:
          r[ACC] = sat(x + y);
          break;
        case Op.ADDSI:
          r[ACC] = sat(x + ((M << 16) | 0)); // S.15 << 16 (p.15)
          break;
        case Op.SUB:
          r[ACC] = (x - y) | 0;
          break;
        case Op.SUBS:
          r[ACC] = sat(x - y);
          break;
        case Op.SL:
          r[ACC] = x << (M & 31);
          break;
        case Op.SLR:
          r[ACC] = x << (y & 31);
          break;
        case Op.SLS:
          r[ACC] = sat(x * 2 ** (M & 31));
          break;
        case Op.SLSR:
          r[ACC] = sat(x * 2 ** (y & 31));
          break;
        case Op.SR:
          r[ACC] = x >>> (M & 31);
          break;
        case Op.SRR:
          r[ACC] = x >>> (y & 31);
          break;
        case Op.SRA:
          r[ACC] = x >> (M & 31);
          break;
        case Op.SRAR:
          r[ACC] = x >> (y & 31);
          break;
        case Op.MULTRR:
          r[ACC] = sat(mulFrac(x, y)); // -1.0 * -1.0 saturates (p.20)
          break;
        case Op.MULTRI:
          r[ACC] = sat(mulFrac(x, (M << 16) | 0)); // {S.15, 0x0000} (p.21)
          break;
        case Op.NEG:
          r[ACC] = sat(-x);
          break;
        case Op.CLRACC64:
          this.accHi = 0;
          this.accLo = 0;
          break;
        case Op.MACRR: // ACC64 += X * Y (p.18)
          this.mac(x, y);
          break;
        case Op.MACRI: // ACC64 += reg * {S.15, 0x0000} (p.18)
          this.mac(x, (M << 16) | 0);
          break;
        case Op.MACRD: // ACC64 += reg * {[ADDRESS], 0x0000} (p.18)
          this.mac(x, ((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0);
          break;
        case Op.MACID: // ACC64 += {S.7, 0x000000} * {[ADDRESS], 0x0000} (p.19)
          this.mac((R << 24) | 0, ((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0);
          break;
        case Op.MACHRR: // ACC64 += X * (Y >> 3), S3.60 (p.19)
          this.mac(x, y >> 3);
          break;
        case Op.MACHRI: // ACC64 += reg * {(S.15 >> 3), 0x0000} (p.19)
          this.mac(x, (((M << 16) >> 19) << 16) | 0);
          break;
        case Op.MACHRD: // ACC64 += reg * {[ADDRESS] >> 3, 0x0000} (p.20)
          this.mac(
            x,
            ((((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) >> 19) << 16) | 0,
          );
          break;
        case Op.MACHID: // ACC64 += {S.7, 0x000000} * {[ADDRESS] >> 3, 0x0000} (p.20)
          this.mac(
            (R << 24) | 0,
            ((((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) >> 19) << 16) | 0,
          );
          break;
        case Op.LOG2:
          r[ACC] = log2S526(x);
          break;
        case Op.EXP2:
          r[ACC] = exp2S31(x);
          break;
        case Op.RDACC64U: // p.26
          r[R & 0x1f] = this.accHi;
          break;
        case Op.RDACC64L:
          r[R & 0x1f] = this.accLo | 0;
          break;
        case Op.LDACC64U:
          this.accHi = x;
          break;
        case Op.LDACC64L:
          this.accLo = x >>> 0;
          break;
        case Op.SAT64: // ACC64[63:32] << 3, saturated (p.28); the low word is not shifted in (UNVERIFIED)
          r[R & 0x1f] = sat(this.accHi * 8);
          break;
        // All-pass pairs (pp.35-37). Products keep the 32 MSBs like MULTRR (floor); the sum with ACC32 or R15
        // is saturated (UNVERIFIED: the IS does not say whether these adds saturate or wrap). The "B" half
        // writes the old ACC32 (its top 16 bits, as WRDEL) before ACC32 is replaced.
        case Op.APA: {
          // ACC32 = [ADDRESS] * S.7 + ACC32, R15 = [ADDRESS]
          const t = ((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0;
          r[ACC] = sat(mulFrac(t, (R << 24) | 0) + (r[ACC] as number));
          r[15] = t;
          break;
        }
        case Op.APB: {
          // [ADDRESS] = ACC32, ACC32 = ACC32 * S.7 + R15
          const a = r[ACC] as number;
          delay[((M & DELAY_MASK) + counter) & DELAY_MASK] = a >> 16;
          r[ACC] = sat(mulFrac(a, (R << 24) | 0) + (r[15] as number));
          break;
        }
        case Op.APRA: {
          // ACC32 = [ADDRESS] * -CREG + ACC32, R15 = [ADDRESS]; -(-1.0) saturates as NEG does (UNVERIFIED)
          const t = ((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0;
          r[ACC] = sat(mulFrac(t, sat(-x)) + (r[ACC] as number));
          r[15] = t;
          break;
        }
        case Op.APRB: {
          const a = r[ACC] as number;
          delay[((M & DELAY_MASK) + counter) & DELAY_MASK] = a >> 16;
          r[ACC] = sat(mulFrac(a, x) + (r[15] as number));
          break;
        }
        case Op.APRRA: {
          // ACC32 = @CREGY[14:0] * -CREGX + ACC32, R15 = @CREGY[14:0] (@: counter added, as RDDELX)
          const t = ((delay[((y & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0;
          r[ACC] = sat(mulFrac(t, sat(-x)) + (r[ACC] as number));
          r[15] = t;
          break;
        }
        case Op.APRRB: {
          const a = r[ACC] as number;
          delay[((y & DELAY_MASK) + counter) & DELAY_MASK] = a >> 16;
          r[ACC] = sat(mulFrac(a, x) + (r[15] as number));
          break;
        }
        case Op.APMA: {
          // ACC32 = MREG * -CREG + ACC32, R15 = MREG
          const t = mregs[M & 0x7f] as number;
          r[ACC] = sat(mulFrac(t, sat(-x)) + (r[ACC] as number));
          r[15] = t;
          break;
        }
        case Op.APMB: {
          const a = r[ACC] as number;
          mregs[M & 0x7f] = a;
          r[ACC] = sat(mulFrac(a, x) + (r[15] as number));
          break;
        }
        case Op.CPY_CC:
          r[R & 0x1f] = y;
          break;
        case Op.CPY_CM:
          r[R & 0x1f] = mregs[M & 0x7f] as number;
          break;
        case Op.CPY_CS:
          r[R & 0x1f] = this.readSfr(M & 0x3f) | 0;
          break;
        case Op.CPY_MC:
          mregs[M & 0x7f] = x;
          break;
        case Op.CPY_SC:
          this.writeSfr(M & 0x3f, x);
          break;
        case Op.CPY_CMX:
          r[R & 0x1f] = mregs[y & 0x7f] as number;
          break;
        case Op.RDDEL:
          r[R & 0x1f] = ((delay[((M & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0;
          break;
        case Op.WRDEL:
          delay[((M & DELAY_MASK) + counter) & DELAY_MASK] = x >> 16; // CREG31:16 (p.27)
          break;
        case Op.RDDELX:
          r[R & 0x1f] = ((delay[((y & DELAY_MASK) + counter) & DELAY_MASK] as number) * 65536) | 0;
          break;
        case Op.WRDELX:
          delay[((x & DELAY_MASK) + counter) & DELAY_MASK] = y >> 16;
          break;
        case Op.RDDIRX:
          r[R & 0x1f] = ((delay[y & DELAY_MASK] as number) * 65536) | 0;
          break;
        case Op.WRDIRX:
          delay[x & DELAY_MASK] = y >> 16;
          break;
        case Op.WRDLD:
          r[R & 0x1f] = (M << 16) | 0; // Imm16 into bits 31:16, zeros below (p.28)
          break;
        case Op.INV:
          r[ACC] = ~x;
          break;
        case Op.OR:
          r[ACC] = x | y;
          break;
        case Op.ORI:
          r[ACC] = x | M;
          break;
        case Op.AND:
          r[ACC] = x & y;
          break;
        case Op.ANDI:
          r[ACC] = x & M;
          break;
        case Op.XOR:
          r[ACC] = x ^ y;
          break;
        case Op.XORI:
          r[ACC] = x ^ M;
          break;
        case Op.JGEZ:
          if (x >= 0) pc += M & 0xfff;
          break;
        case Op.JNEG:
          if (x < 0) pc += M & 0xfff;
          break;
        case Op.JNZ:
          if (x !== 0) pc += M & 0xfff;
          break;
        case Op.JZ:
          if (x === 0) pc += M & 0xfff;
          break;
        case Op.JZC:
          if (x < 0 !== (r[ACC] as number) < 0) pc += M & 0xfff;
          break;
        case Op.JMP:
          pc += M & 0xfff;
          break;
        case Op.CHR: {
          // R field: N (bit 3), LFO (bits 2:1), W (bit 0) (p.37); depth in R15[30:16].
          const k = (R >> 1) & 3;
          let w = (R & 1 ? this.lfoC[k] : this.lfoS[k]) as number;
          if (R & 8) w = sat(-w);
          const depth = ((r[15] as number) >>> 16) & 0x7fff;
          const pos = ((w + TWO31) / 2 ** 32) * depth; // LFO scaled to 0..1 (DS_V1 p.14)
          const i = Math.floor(pos);
          const a = (delay[((M & DELAY_MASK) + i + counter) & DELAY_MASK] as number) * 65536;
          const b = (delay[((M & DELAY_MASK) + i + 1 + counter) & DELAY_MASK] as number) * 65536;
          r[ACC] = sat(Math.floor(a + (b - a) * (pos - i)));
          break;
        }
        case Op.SET: {
          this.user[(M >> 5) & 1] = ((x >>> (M & 0x1f)) & 1) === 1; // USERn = CREG bit N (p.38)
          break;
        }
        case Op.INTERP: {
          // ACC32 = ([b + 1] - [b]) * (CREG15:0 << 15) + [b], b = CREG30:16 + ADDRESS (p.38)
          const base = ((x >>> 16) & 0x7fff) + (M & DELAY_MASK);
          const s0 = (delay[(base + counter) & DELAY_MASK] as number) * 65536;
          const s1 = (delay[(base + 1 + counter) & DELAY_MASK] as number) * 65536;
          r[ACC] = sat(mulFrac(s1 - s0, (x & 0xffff) * 32768) + s0);
          break;
        }
      }
    }
  }
}

function toS31(v: number): number {
  return sat(Math.round(v * TWO31));
}

export function createEmulator(sampleRate: number): Emulator {
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) {
    throw new RangeError(`createEmulator: sample rate must be a positive number, got ${sampleRate}`);
  }
  return new FxCoreEmulator(sampleRate);
}
