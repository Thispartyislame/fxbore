/**
 * Audio assertions (brief §5 gate 5) for the two high-gain blocks, dyn.chainsaw (Chainsaw Distortion) and
 * dyn.metal (Scooped Metal). Real lower -> compile -> assemble -> emulator. Every setting of both blocks can
 * follow a pot (Steve's rule), so each one is also measured with a pot at 3+ positions.
 *
 * EQ bands are measured on small sines (amplitude 0.002) at the lowest drive, where both clippers are
 * linear, as the gain with a band set against the same patch with that band at 0% (flat); that isolates the
 * band from the fixed filters around the clippers. Numbers printed by the tests are quoted in the block report.
 */
import { describe, expect, it } from 'vitest';
import type { ControlState, ParamBinding, PatchGraph } from '@fxstudio/contracts';
// @fxstudio/audio is not a dependency of this package; the clip synthesizer is a pure module (see clips.ts).
import { renderClip } from '../../../audio/src/clips.ts';
import { atRate, c, chain, db, FS, patch, rms, run, sine } from './harness.ts';

const peak = (xs: number[]) => xs.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** The chip reads a pot as 12 bits (DS_V1 p.21): position p reads round(p * 4095) / 4096. */
const potReading = (p: number) => Math.round(p * 4095) / 4096;
const pots = (p: number): Array<{ at: number; set: Partial<ControlState> }> => [
  { at: 0, set: { pots: [p, 0, 0, 0, 0, 0] as ControlState['pots'] } },
];

/** Amplitude of the `hz` component of xs (single-bin DFT; xs spans whole periods). */
function toneAmp(xs: number[], hz: number, fs = FS): number {
  let re = 0;
  let im = 0;
  xs.forEach((v, i) => {
    re += v * Math.cos((2 * Math.PI * hz * i) / fs);
    im -= v * Math.sin((2 * Math.PI * hz * i) / fs);
  });
  return (2 * Math.hypot(re, im)) / xs.length;
}

/** Total harmonic distortion of a steady tone at f0 (harmonics up to half the sample rate). */
function thd(xs: number[], f0: number): number {
  let s = 0;
  for (let h = 2; h * f0 < FS / 2; h++) s += toneAmp(xs, h * f0) ** 2;
  return Math.sqrt(s) / toneAmp(xs, f0);
}

/** Steady-state amplitude of the `hz` tone at the output for a small sine in (optionally with a pot at p). */
function toneOut(g: PatchGraph, hz: number, p?: number, amp = 0.002): number {
  const fs = g.globals.sampleRate;
  const settle = Math.round(fs * 0.2);
  const len = Math.round((fs / hz) * Math.max(1, Math.round((fs * 0.1) / (fs / hz))));
  const o = run(g, {
    n: settle + len,
    left: (i) => amp * Math.sin((2 * Math.PI * hz * i) / fs),
    ...(p === undefined ? {} : { controls: pots(p) }),
  });
  return toneAmp(o.l.slice(settle), hz, fs);
}

/** A 220 Hz sine at 0.1 (-20 dBFS) through the patch: THD and crest factor (peak / RMS) in dB. */
function distortion(g: PatchGraph, p?: number): { thd: number; crestDb: number } {
  const settle = 9600;
  const len = 4800; // 22 periods of 220 Hz at 48 kHz
  const o = run(g, {
    n: settle + len,
    left: sine(220, 0.1),
    ...(p === undefined ? {} : { controls: pots(p) }),
  });
  const y = o.l.slice(settle);
  return { thd: thd(y, 220), crestDb: db(peak(y) / rms(y)) };
}

/** `type` with one param wired from Pot 1 (no smoothing) and the other params constant. */
function potted(type: string, param: string, params: Record<string, ParamBinding>): PatchGraph {
  return patch(
    [
      ['in', 'io.input'],
      ['k', 'control.pot', { smooth: c(false) }],
      ['b', type, params],
      ['out', 'io.output'],
    ],
    [
      ['in.l', 'b.in'],
      ['k.out', `b.${param}`],
      ['b.out', 'out.l'],
    ],
  );
}

const riff = renderClip('guitar-riff', FS)[0]!;
const chords = renderClip('guitar-chords', FS)[0]!;
function clipPeakDb(type: string, clip: Float32Array, params: Record<string, ParamBinding> = {}): number {
  const o = run(chain(type, params), { n: clip.length, left: (i) => clip[i]! });
  return db(peak(o.l));
}

/** Band gain in dB at `hz`: `band` at `pct` against the same patch with it at 0%. */
function bandDb(
  type: string,
  base: Record<string, ParamBinding>,
  band: string,
  pct: number,
  hz: number,
  fs = FS,
): number {
  const g = (v: number) => atRate(chain(type, { ...base, [band]: c(v) }), fs);
  return db(toneOut(g(pct), hz) / toneOut(g(0), hz));
}

const CHAINSAW_FLAT = { drive: c(0), low: c(0), mid: c(0), high: c(0) };
const METAL_FLAT = { drive: c(0), low: c(0), mid: c(0), high: c(0) };

describe('both blocks', () => {
  it.each(['dyn.chainsaw', 'dyn.metal'])(
    '%s: the default Level puts the guitar riff peak at about -12 dBFS, without clipping at the end',
    (type) => {
      const riffDb = clipPeakDb(type, riff);
      const chordsDb = clipPeakDb(type, chords);
      console.log(
        `${type} defaults: guitar-riff peak ${riffDb.toFixed(2)} dBFS, guitar-chords ${chordsDb.toFixed(2)}`,
      );
      expect(Math.abs(riffDb + 12)).toBeLessThan(0.5);
      expect(chordsDb).toBeLessThan(-10);
    },
  );

  it.each(['dyn.chainsaw', 'dyn.metal'])(
    '%s: more drive, more distortion (THD up, crest factor down)',
    (type) => {
      const flat = type === 'dyn.chainsaw' ? CHAINSAW_FLAT : METAL_FLAT;
      const rows = [0, 25, 50, 100].map((d) => ({ d, ...distortion(chain(type, { ...flat, drive: c(d) })) }));
      console.log(
        `${type} drive -> THD / crest: ` +
          rows.map((r) => `${r.d}%: ${(100 * r.thd).toFixed(1)}% / ${r.crestDb.toFixed(2)} dB`).join(', '),
      );
      // 0%: nearly clean (a pure sine has a crest factor of 3.01 dB).
      expect(rows[0]!.thd).toBeLessThan(0.01);
      expect(rows[0]!.crestDb).toBeGreaterThan(2.9);
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i]!.thd).toBeGreaterThan(rows[i - 1]!.thd);
        expect(rows[i]!.crestDb).toBeLessThan(rows[i - 1]!.crestDb);
      }
      // 100%: squared off (a square wave has a crest factor of 0 dB).
      expect(rows[3]!.thd).toBeGreaterThan(0.4);
      expect(rows[3]!.crestDb).toBeLessThan(0.5);
    },
  );

  it.each(['dyn.chainsaw', 'dyn.metal'])('%s: Drive from a pot at 0, 50 and 100%%', (type) => {
    const flat = type === 'dyn.chainsaw' ? CHAINSAW_FLAT : METAL_FLAT;
    const g = potted(type, 'drive', flat);
    const rows = [0, 0.5, 1].map((p) => ({ p, ...distortion(g, p) }));
    console.log(
      `${type} Drive pot -> THD / crest: ` +
        rows.map((r) => `${r.p}: ${(100 * r.thd).toFixed(1)}% / ${r.crestDb.toFixed(2)} dB`).join(', '),
    );
    expect(rows[1]!.thd).toBeGreaterThan(rows[0]!.thd);
    expect(rows[2]!.thd).toBeGreaterThan(rows[1]!.thd);
    expect(rows[2]!.crestDb).toBeLessThan(rows[0]!.crestDb);
    // The pot gives the same gain as the constant setting (EXP2 at run time vs the exact ratio).
    for (const p of [0, 0.5]) {
      const pct = 100 * potReading(p);
      const a = toneOut(g, 220, p, 0.002);
      const b = toneOut(chain(type, { ...flat, drive: c(pct) }), 220, undefined, 0.002);
      console.log(`${type} Drive pot ${p} vs constant ${pct.toFixed(2)}%: ${db(a / b).toFixed(3)} dB`);
      expect(Math.abs(db(a / b))).toBeLessThan(0.05);
    }
  });

  it.each(['dyn.chainsaw', 'dyn.metal'])('%s: Level from a pot at 0, 50 and 100%% gets louder', (type) => {
    const g = potted(type, 'level', {});
    const levels = [0, 0.5, 1].map((p) => {
      const o = run(g, { n: 24000, left: (i) => riff[i]!, controls: pots(p) });
      return db(rms(o.l));
    });
    console.log(`${type} Level pot 0 / 0.5 / 1: ${levels.map((v) => v.toFixed(2)).join(' / ')} dBFS RMS`);
    expect(levels[1]!).toBeGreaterThan(levels[0]! + 6);
    // Linear in the ratio over -40..0 dB: past the middle the end of the block clips, so the last step is small.
    expect(levels[2]!).toBeGreaterThan(levels[1]! + 0.5);
  });
});

describe('dyn.chainsaw EQ (peaking bands at 100, 650 and 1600 Hz)', () => {
  const bands = { low: 100, mid: 650, high: 1600 } as const;

  it('each band boosts and cuts 15 dB at its own centre and leaves far-away frequencies nearly alone', () => {
    const far = { low: 3000, mid: 60, high: 60 } as const;
    for (const [band, hz] of Object.entries(bands) as Array<[keyof typeof bands, number]>) {
      const up = bandDb('dyn.chainsaw', CHAINSAW_FLAT, band, 100, hz);
      const down = bandDb('dyn.chainsaw', CHAINSAW_FLAT, band, -100, hz);
      const farUp = bandDb('dyn.chainsaw', CHAINSAW_FLAT, band, 100, far[band]);
      console.log(
        `chainsaw ${band}: +100% at ${hz} Hz ${up.toFixed(2)} dB, -100% ${down.toFixed(2)} dB; ` +
          `+100% at ${far[band]} Hz ${farUp.toFixed(2)} dB`,
      );
      expect(Math.abs(up - 15)).toBeLessThan(0.3);
      expect(Math.abs(down + 15)).toBeLessThan(0.3);
      expect(Math.abs(farUp)).toBeLessThan(1.5);
    }
  });

  it('the signature setting (Low and High at +100%) lifts the lows and the upper mids, not the middle', () => {
    const sig = { ...CHAINSAW_FLAT, low: c(100), high: c(100) };
    const at = (hz: number) =>
      db(toneOut(chain('dyn.chainsaw', sig), hz) / toneOut(chain('dyn.chainsaw', CHAINSAW_FLAT), hz));
    const r = { 100: at(100), 350: at(350), 1600: at(1600) };
    console.log(
      `chainsaw Low+High +100%: 100 Hz ${r[100].toFixed(2)}, 350 Hz ${r[350].toFixed(2)}, 1600 Hz ${r[1600].toFixed(2)} dB`,
    );
    expect(r[100]).toBeGreaterThan(14);
    expect(r[1600]).toBeGreaterThan(14);
    expect(r[350]).toBeLessThan(r[100] - 5);
  });

  it('each band from a pot at 0, 50 and 100% cuts, stays flat, boosts at its centre', () => {
    for (const [band, hz] of Object.entries(bands)) {
      const g = potted('dyn.chainsaw', band, CHAINSAW_FLAT);
      const ref = toneOut(chain('dyn.chainsaw', CHAINSAW_FLAT), hz);
      const got = [0, 0.5, 1].map((p) => db(toneOut(g, hz, p) / ref));
      const want = [0, 0.5, 1].map((p) => 15 * (2 * potReading(p) - 1));
      console.log(
        `chainsaw ${band} pot 0 / 0.5 / 1 at ${hz} Hz: ${got.map((v) => v.toFixed(2)).join(' / ')} dB`,
      );
      got.forEach((v, i) => expect(Math.abs(v - want[i]!)).toBeLessThan(0.3));
    }
  });
});

describe('dyn.metal EQ (Low shelf 120 Hz, High shelf 3 kHz, parametric Mid)', () => {
  it('Low boosts and cuts the bass, High the treble, each by up to 15 dB, and not the other end', () => {
    const lowUp = bandDb('dyn.metal', METAL_FLAT, 'low', 100, 60);
    const lowDown = bandDb('dyn.metal', METAL_FLAT, 'low', -100, 60);
    const lowFar = bandDb('dyn.metal', METAL_FLAT, 'low', 100, 3000);
    const highUp = bandDb('dyn.metal', METAL_FLAT, 'high', 100, 8000);
    const highDown = bandDb('dyn.metal', METAL_FLAT, 'high', -100, 8000);
    const highFar = bandDb('dyn.metal', METAL_FLAT, 'high', 100, 100);
    console.log(
      `metal Low +/-100% at 60 Hz: ${lowUp.toFixed(2)} / ${lowDown.toFixed(2)} dB, +100% at 3 kHz ${lowFar.toFixed(2)}; ` +
        `High +/-100% at 8 kHz: ${highUp.toFixed(2)} / ${highDown.toFixed(2)} dB, +100% at 100 Hz ${highFar.toFixed(2)}`,
    );
    expect(lowUp).toBeGreaterThan(13.5);
    expect(lowDown).toBeLessThan(-13.5);
    expect(Math.abs(lowFar)).toBeLessThan(1);
    expect(highUp).toBeGreaterThan(12.5);
    expect(highDown).toBeLessThan(-12.5);
    expect(Math.abs(highFar)).toBeLessThan(0.3);
    // Shelf cuts mirror the boosts (the split moves with the gain, see stages.ts shelfSplitHz).
    expect(Math.abs(lowUp + lowDown)).toBeLessThan(0.3);
    expect(Math.abs(highUp + highDown)).toBeLessThan(1);
  });

  it(
    'Low and High from a pot at 0, 25, 50, 75 and 100% match the constant settings',
    { timeout: 60_000 },
    () => {
      let worst = 0;
      for (const [band, hzs] of [
        ['low', [60, 100, 400, 1000]],
        ['high', [1000, 3000, 8000]],
      ] as const) {
        const g = potted('dyn.metal', band, METAL_FLAT);
        const got: number[] = [];
        for (const p of [0, 0.25, 0.5, 0.75, 1]) {
          const pct = -100 + 200 * potReading(p);
          for (const hz of hzs) {
            const ref = toneOut(chain('dyn.metal', METAL_FLAT), hz);
            const viaPot = db(toneOut(g, hz, p) / ref);
            const viaConst = db(toneOut(chain('dyn.metal', { ...METAL_FLAT, [band]: c(pct) }), hz) / ref);
            worst = Math.max(worst, Math.abs(viaPot - viaConst));
            if (hz === hzs[hzs.length === 4 ? 0 : 2]) got.push(viaPot);
          }
        }
        console.log(
          `metal ${band} pot 0..1 (${band === 'low' ? 60 : 8000} Hz): ${got.map((v) => v.toFixed(2)).join(' / ')} dB`,
        );
        for (let i = 1; i < got.length; i++) expect(got[i]!).toBeGreaterThan(got[i - 1]!);
      }
      console.log(`metal Low/High pot vs constant: worst difference ${worst.toFixed(3)} dB`);
      expect(worst).toBeLessThan(0.15);
    },
  );

  /** Frequency (1/48-octave grid within +-1/2 octave of f) where the Mid boost is largest, and its size. */
  function midPeak(g: (pct: number) => PatchGraph, f: number, p?: number): { hz: number; dB: number } {
    let best = { hz: 0, dB: -Infinity };
    for (let i = -24; i <= 24; i++) {
      const hz = f * 2 ** (i / 48);
      const v = db(toneOut(g(100), hz, p) / toneOut(chain('dyn.metal', METAL_FLAT), hz));
      if (v > best.dB) best = { hz, dB: v };
    }
    return best;
  }

  it(
    'Mid Level boosts and cuts 15 dB at Mid Frequency, and Mid Frequency moves the peak (300, 1000, 3000 Hz)',
    { timeout: 60_000 },
    () => {
      const peaks: number[] = [];
      for (const f of [300, 1000, 3000]) {
        const base = { ...METAL_FLAT, freq: c(f) };
        const up = bandDb('dyn.metal', base, 'mid', 100, f);
        const down = bandDb('dyn.metal', base, 'mid', -100, f);
        const pk = midPeak((v) => chain('dyn.metal', { ...base, mid: c(v) }), f);
        peaks.push(pk.hz);
        console.log(
          `metal Mid at ${f} Hz: +100% ${up.toFixed(2)} dB, -100% ${down.toFixed(2)} dB at ${f} Hz; ` +
            `largest boost ${pk.dB.toFixed(2)} dB at ${pk.hz.toFixed(0)} Hz (${((100 * pk.hz) / f - 100).toFixed(1)}%)`,
        );
        expect(Math.abs(up - 15)).toBeLessThan(0.3);
        expect(Math.abs(down + 15)).toBeLessThan(0.3);
        // The filter leans upwards at high centres (largest boost at +7% for 3 kHz in our float model).
        expect(pk.hz).toBeGreaterThanOrEqual(f * 0.99);
        expect(pk.hz).toBeLessThan(f * 1.1);
      }
      expect(peaks[1]!).toBeGreaterThan(peaks[0]! * 2.5);
      expect(peaks[2]!).toBeGreaterThan(peaks[1]! * 2.5);
    },
  );

  it(
    'Mid Frequency from a pot at 3 positions moves the peak up, matching the constant setting',
    { timeout: 60_000 },
    () => {
      const g = potted('dyn.metal', 'freq', { ...METAL_FLAT, mid: c(100) });
      const found: number[] = [];
      let worst = 0;
      for (const p of [0.1, 0.4, 0.9]) {
        const f = 200 + 4800 * potReading(p);
        // Gain at the set frequency itself, by pot and by the constant setting.
        const ref = toneOut(chain('dyn.metal', METAL_FLAT), f);
        const viaPot = db(toneOut(g, f, p) / ref);
        const viaConst = db(toneOut(chain('dyn.metal', { ...METAL_FLAT, mid: c(100), freq: c(f) }), f) / ref);
        const pk = midPeak(() => g, f, p);
        found.push(pk.hz);
        worst = Math.max(worst, Math.abs(viaPot - viaConst));
        console.log(
          `metal Mid Frequency pot ${p} (${f.toFixed(0)} Hz): ${viaPot.toFixed(2)} dB at ${f.toFixed(0)} Hz ` +
            `(constant ${viaConst.toFixed(2)}), largest boost at ${pk.hz.toFixed(0)} Hz`,
        );
        expect(Math.abs(viaPot - 15)).toBeLessThan(0.3);
      }
      expect(found[1]!).toBeGreaterThan(found[0]! * 2);
      expect(found[2]!).toBeGreaterThan(found[1]! * 1.5);
      console.log(`metal Mid Frequency pot vs constant: worst difference ${worst.toFixed(4)} dB`);
      expect(worst).toBeLessThan(0.01);
    },
  );

  it('Mid Level from a pot at 0, 50 and 100% cuts, stays flat, boosts at Mid Frequency', () => {
    const g = potted('dyn.metal', 'mid', METAL_FLAT);
    const ref = toneOut(chain('dyn.metal', METAL_FLAT), 800);
    const got = [0, 0.5, 1].map((p) => db(toneOut(g, 800, p) / ref));
    console.log(`metal Mid Level pot 0 / 0.5 / 1 at 800 Hz: ${got.map((v) => v.toFixed(2)).join(' / ')} dB`);
    [0, 0.5, 1].forEach((p, i) => expect(Math.abs(got[i]! - 15 * (2 * potReading(p) - 1))).toBeLessThan(0.3));
  });

  it('keeps the Mid centre at other sample rates (1000 Hz at 32 and 44.1 kHz; capped at fs / 6.5 at 24 kHz)', () => {
    for (const fs of [32000, 44100]) {
      const up = bandDb('dyn.metal', { ...METAL_FLAT, freq: c(1000) }, 'mid', 100, 1000, fs);
      console.log(`metal Mid +100% at 1000 Hz, ${fs} Hz: ${up.toFixed(2)} dB`);
      expect(Math.abs(up - 15)).toBeLessThan(0.3);
    }
    const capped = bandDb('dyn.metal', { ...METAL_FLAT, freq: c(5000) }, 'mid', 100, 24000 / 6.5, 24000);
    console.log(
      `metal Mid 5000 Hz at 24 kHz, measured at ${(24000 / 6.5).toFixed(0)} Hz: ${capped.toFixed(2)} dB`,
    );
    expect(Math.abs(capped - 15)).toBeLessThan(0.3);
  });
});
