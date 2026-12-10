import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { PLAYER_PAYLOAD_VERSION, type PlayerPayload } from '@fxstudio/contracts';
import { hexToImage, toolchain } from '@fxstudio/fxcore-core';
import {
  escapeHtmlText,
  jsonForScript,
  PLAYER_TEMPLATE_INPUTS,
  PlayerPayloadError,
  renderPlayerHtml,
} from '../src/index.ts';
import { PLAYER_TEMPLATE } from '../src/template.generated.ts';
import { createPressHold, MIN_PRESS_MS, pressSwitchesOf } from '../src/page/press.ts';
import { wheelStep } from '../src/page/wheel.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** −6 dB on the left output (packages/audio README: verified in Chromium against the emulator). */
const SOURCE = 'cpy_cs r0, in0\nmultri r0, 0.5\ncpy_sc out0, acc32\n';

function payload(over: Partial<PlayerPayload> = {}): PlayerPayload {
  const image = toolchain.assemble(SOURCE).image!;
  return {
    playerVersion: PLAYER_PAYLOAD_VERSION,
    title: 'Half volume',
    notes: 'Listen for the level.',
    exportedAt: '2026-12-09T10:00:00.000Z',
    sampleRate: 48000,
    programHex: toolchain.toHex(image),
    digest: image.digest,
    initialControls: {
      pots: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
      switches: [false, false, false, false, false],
      tap: false,
      enabled: true,
    },
    controls: [{ control: { kind: 'pot', index: 0 }, label: 'Volume' }],
    usesLeds: false,
    ...over,
  };
}

/** The payload element's text, as the HTML parser would end it (at the first `</script`). */
function payloadText(html: string): string {
  const open = '<script type="application/json" id="fxstudio-payload">';
  const start = html.indexOf(open);
  expect(start).toBeGreaterThan(0);
  const from = start + open.length;
  return html.slice(from, html.toLowerCase().indexOf('</script', from));
}

const count = (s: string, sub: string) => s.split(sub).length - 1;

describe('renderPlayerHtml', () => {
  it('puts the payload in as JSON that parses back to the same payload', () => {
    const p = payload();
    const html = renderPlayerHtml(p);
    expect(JSON.parse(payloadText(html))).toEqual(p);
    expect(html.startsWith('<!doctype html>')).toBe(true);
  });

  it('a title or notes holding </script>, <!-- or line separators stay text', () => {
    const evil = '</script><script>alert(1)</script><!-- \u2028\u2029 & "q" \'a\'';
    const p = payload({ title: evil, notes: evil });
    const html = renderPlayerHtml(p);
    // The template's own <script> elements are the only ones: the payload adds none and closes none.
    expect(count(html.toLowerCase(), '</script')).toBe(count(PLAYER_TEMPLATE.toLowerCase(), '</script'));
    expect(count(html.toLowerCase(), '<script')).toBe(count(PLAYER_TEMPLATE.toLowerCase(), '<script'));
    expect(html).not.toContain('alert(1)</script>');
    expect(html).not.toContain('<!-- ');
    expect(payloadText(html)).not.toMatch(/[\u2028\u2029]/);
    expect(JSON.parse(payloadText(html))).toEqual(p);
    // <title> holds the escaped text.
    expect(html).toContain(`<title>${escapeHtmlText(evil.trim())}</title>`);
    expect(html).toContain('<title>&lt;/script&gt;&lt;script&gt;alert(1)');
  });

  it('replacement patterns and slot names in the payload stay literal', () => {
    const p = payload({ title: "$& $' $` %%PAYLOAD%%", notes: '%%TITLE%% $1' });
    const html = renderPlayerHtml(p);
    expect(JSON.parse(payloadText(html))).toEqual(p);
    expect(html).toContain('<title>$&amp; $&#39; $` %%PAYLOAD%%</title>');
  });

  it('round-trips the program: the hex in the page reads back to the same image', () => {
    const p = payload();
    const back = JSON.parse(payloadText(renderPlayerHtml(p))) as PlayerPayload;
    const a = hexToImage(p.programHex);
    const b = hexToImage(back.programHex);
    expect(back.programHex).toBe(p.programHex);
    expect(b.digest).toBe(p.digest);
    expect(b.instructions).toEqual(a.instructions);
    expect(b.instructions).toEqual(toolchain.assemble(SOURCE).image!.instructions);
  });

  it('holds no web addresses (nothing is fetched from anywhere)', () => {
    const html = renderPlayerHtml(payload());
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/\/\/[a-z0-9-]+\.[a-z]{2,}\//i);
    // The policy forbids network requests outright.
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("default-src 'none'");
  });

  it('uses no eval or Function constructor', () => {
    expect(PLAYER_TEMPLATE).not.toMatch(/\beval\(|new Function\(|unsafe-eval/);
  });

  it("allows exactly the page's own script by hash", () => {
    const m = /<script>([\s\S]*?)<\/script>/.exec(PLAYER_TEMPLATE);
    expect(m).not.toBeNull();
    const hash = createHash('sha256').update(m![1]!, 'utf8').digest('base64');
    expect(PLAYER_TEMPLATE).toContain(`script-src 'sha256-${hash}' data:`);
  });

  it('refuses payloads that cannot play, in plain words', () => {
    expect(() => renderPlayerHtml(payload({ playerVersion: 2 as 1 }))).toThrow(PlayerPayloadError);
    expect(() => renderPlayerHtml(payload({ programHex: 'nonsense' }))).toThrow(/not a valid FXCore \.hex/);
    expect(() => renderPlayerHtml(payload({ digest: 'ab'.repeat(32) }))).toThrow(/does not match/);
    expect(() => renderPlayerHtml(payload({ sampleRate: 0 }))).toThrow(/sample rate/);
  });

  it('jsonForScript escapes every character that matters in HTML', () => {
    expect(jsonForScript({ a: '<>&\u2028\u2029' })).toBe('{"a":"\\u003c\\u003e\\u0026\\u2028\\u2029"}');
  });
});

describe('press switches (ADR-029)', () => {
  it('pressSwitches goes into the page and back unchanged', () => {
    const p = payload({ pressSwitches: [0, 3] });
    expect((JSON.parse(payloadText(renderPlayerHtml(p))) as PlayerPayload).pressSwitches).toEqual([0, 3]);
  });

  it('the page keeps whole numbers 0..4 only, once each, in order; an old file has none', () => {
    expect(pressSwitchesOf({})).toEqual([]);
    expect(pressSwitchesOf(payload())).toEqual([]);
    expect(pressSwitchesOf({ pressSwitches: [] })).toEqual([]);
    expect(pressSwitchesOf({ pressSwitches: [4, 0, 0, 2] })).toEqual([0, 2, 4]);
    const junk = [-1, 5, 1.5, NaN, Infinity, '1', null, { i: 1 }, 3] as unknown as number[];
    expect(pressSwitchesOf({ pressSwitches: junk })).toEqual([3]);
    expect(pressSwitchesOf({ pressSwitches: 'nonsense' as unknown as number[] })).toEqual([]);
  });

  it('a fast click is held for the shortest press; a click on its own is one whole press', () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      const log: boolean[] = [];
      const h = createPressHold(
        (d) => log.push(d),
        MIN_PRESS_MS,
        () => t,
      );
      h.press();
      h.release();
      h.click();
      expect(log).toEqual([true]);
      vi.advanceTimersByTime(MIN_PRESS_MS);
      expect(log).toEqual([true, false]);
      t += 1000;
      h.click();
      vi.advanceTimersByTime(MIN_PRESS_MS);
      expect(log).toEqual([true, false, true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the page script reads the field and shows a "Press" label', () => {
    expect(PLAYER_TEMPLATE).toContain('pressSwitches');
    expect(PLAYER_TEMPLATE).toContain('Press');
    expect(PLAYER_TEMPLATE).toContain('each press turns it on or off');
  });
});

describe('the committed template', () => {
  it('is up to date with its sources (else run: pnpm --filter @fxstudio/player build)', () => {
    const stale = Object.entries(PLAYER_TEMPLATE_INPUTS).filter(([path, hash]) => {
      const text = readFileSync(join(repo, path), 'utf8').replace(/\r\n/g, '\n');
      return createHash('sha256').update(text, 'utf8').digest('hex') !== hash;
    });
    expect(stale.map(([p]) => p)).toEqual([]);
    // The emulator and the host are in it, as in the desktop app.
    expect(Object.keys(PLAYER_TEMPLATE_INPUTS)).toEqual(
      expect.arrayContaining([
        'packages/fxcore-core/src/emulator.ts',
        'packages/audio/src/host.ts',
        'packages/audio/src/register.ts',
        'packages/audio/src/dom.ts',
        'packages/audio/src/clips.ts',
      ]),
    );
  });
});

describe('wheelStep', () => {
  it('turns a pot in proportion to the scroll, at most 5 % per event, up for scrolling up', () => {
    expect(wheelStep({ deltaY: -100, deltaMode: 0 })).toBeCloseTo(0.02, 6);
    expect(wheelStep({ deltaY: 100, deltaMode: 0 })).toBeCloseTo(-0.02, 6);
    // 25 one-pixel trackpad events used to slam the knob from 50 % to 100 %.
    expect(25 * wheelStep({ deltaY: -1, deltaMode: 0 })).toBeLessThan(0.01);
    expect(wheelStep({ deltaY: -3, deltaMode: 1 })).toBeCloseTo(0.0198, 6);
    expect(wheelStep({ deltaY: -1, deltaMode: 2 })).toBe(0.05);
    expect(wheelStep({ deltaY: 5000, deltaMode: 0 })).toBe(-0.05);
    expect(wheelStep({ deltaY: Number.NaN, deltaMode: 0 })).toBe(0);
  });
});
