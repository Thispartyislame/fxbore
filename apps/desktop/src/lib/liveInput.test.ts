import { describe, expect, it } from 'vitest';
import { LiveInputError, toLiveInputError } from '@fxstudio/audio';
import {
  clampTrimDb,
  detectOs,
  findRemembered,
  latencyText,
  levelZone,
  LIVE_ERROR_CODES,
  LIVE_SETTINGS_KEY,
  liveErrorText,
  liveHelpSteps,
  liveSource,
  loadLiveSettings,
  meterPos,
  saveLiveSettings,
} from './liveInput.ts';

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

describe('live guitar settings', () => {
  it('are remembered and read back; bad or missing values fall back to safe defaults', () => {
    const st = memory();
    expect(loadLiveSettings(st)).toEqual({ deviceId: '', label: '', input: 1, gainDb: 0 });
    saveLiveSettings({ deviceId: 'abc', label: 'Revelator IO 24', input: 'stereo', gainDb: -3.5 }, st);
    expect(loadLiveSettings(st)).toEqual({
      deviceId: 'abc',
      label: 'Revelator IO 24',
      input: 'stereo',
      gainDb: -3.5,
    });
    st.setItem(LIVE_SETTINGS_KEY, JSON.stringify({ deviceId: 7, input: 3, gainDb: 99 }));
    expect(loadLiveSettings(st)).toEqual({ deviceId: '', label: '', input: 1, gainDb: 24 });
    st.setItem(LIVE_SETTINGS_KEY, '{not json');
    expect(loadLiveSettings(st).input).toBe(1);
    expect(loadLiveSettings(undefined).deviceId).toBe('');
  });

  it('trim is clamped to the engine range (−60..+24 dB)', () => {
    expect(clampTrimDb(-100)).toBe(-60);
    expect(clampTrimDb(30)).toBe(24);
    expect(clampTrimDb(Number.NaN)).toBe(0);
    expect(clampTrimDb(-6.04)).toBe(-6);
  });

  it('the engine source carries device, input and trim', () => {
    expect(liveSource({ deviceId: 'd', label: 'x', input: 2, gainDb: -6 })).toEqual({
      kind: 'live',
      deviceId: 'd',
      input: 2,
      gainDb: -6,
    });
  });

  it('finds the remembered interface by id, else by name; never the hidden placeholder', () => {
    const list = [
      { deviceId: 'default', label: 'Default - Line In (Revelator IO 24)' },
      { deviceId: 'new-id', label: 'Line In (Revelator IO 24)' },
    ];
    expect(findRemembered(list, { deviceId: 'new-id', label: '' })).toBe('new-id');
    expect(findRemembered(list, { deviceId: 'old-id', label: 'Line In (Revelator IO 24)' })).toBe('new-id');
    expect(findRemembered(list, { deviceId: 'old-id', label: 'Other' })).toBe('');
    expect(findRemembered([{ deviceId: '', label: '' }], { deviceId: '', label: '' })).toBe('');
  });
});

describe('live guitar messages', () => {
  it('every engine error code has a plain text and a next step, on every system', () => {
    for (const os of ['windows', 'mac', 'other'] as const)
      for (const code of [...LIVE_ERROR_CODES, 'lost', 'no-device', 'no-inputs'] as const) {
        const p = liveErrorText(code, os);
        expect(p.text.length, `${code} ${os}`).toBeGreaterThan(10);
        expect(p.next.length, `${code} ${os}`).toBeGreaterThan(10);
      }
  });

  it("A4's mapping of browser errors lands on a code we explain", () => {
    for (const name of ['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'Weird']) {
      const e = toLiveInputError(Object.assign(new Error('x'), { name }));
      expect(e).toBeInstanceOf(LiveInputError);
      expect(LIVE_ERROR_CODES).toContain(e.code);
    }
  });

  it('permission denied names the switch to turn on for each system', () => {
    expect(liveErrorText('permission-denied', 'windows').next).toContain(
      "Settings → Privacy & security → Microphone, turn on 'Microphone access' and 'Let desktop apps access your microphone', then press Look again.",
    );
    expect(liveErrorText('permission-denied', 'mac').next).toContain(
      'System Settings → Privacy & Security → Microphone, turn on FXCore Studio',
    );
    expect(liveErrorText('lost').text).toBe('Your interface was disconnected.');
    expect(liveErrorText('unknown', 'other', 'boom').text).toContain('(boom)');
  });

  it('tells Windows, Mac and others apart from the user agent', () => {
    expect(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Edg/140')).toBe(
      'windows',
    );
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe('mac');
    expect(detectOs('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
    expect(liveHelpSteps('windows').join(' ')).toContain('48000 Hz');
    expect(liveHelpSteps('mac').join(' ')).toContain('Audio MIDI Setup');
  });

  it('delay: about the sum when both parts are known; "or more" when one is missing; unknown otherwise', () => {
    expect(latencyText({ input: 10, output: 42 }).text).toBe('Delay: about 52 ms');
    expect(latencyText({ input: null, output: 21.3 }).text).toBe('Delay: about 21 ms or more');
    expect(latencyText({ input: null, output: null }).text).toBe('Delay: unknown');
    expect(latencyText(null).text).toBe('Delay: unknown');
  });
});

describe('input meter scale', () => {
  it('maps −60..0 dBFS onto the bar; the target zone surrounds −12 dBFS', () => {
    expect(meterPos(-60)).toBe(0);
    expect(meterPos(0)).toBe(1);
    expect(meterPos(6)).toBe(1);
    expect(meterPos(-Infinity)).toBe(0);
    expect(meterPos(-12)).toBeCloseTo(0.8);
    expect(levelZone(-12)).toBe('good');
    expect(levelZone(-20)).toBe('low');
    expect(levelZone(-6)).toBe('hot');
    expect(levelZone(-Infinity)).toBe('low');
  });
});
