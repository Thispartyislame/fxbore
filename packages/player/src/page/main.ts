/*
 * The client player page (ADR-027). Runs in the browser from a single .html file opened from disk: no server,
 * no network. Every string from the payload goes into the page with textContent, never as HTML.
 *
 * Audio: the desktop app's engine (packages/audio createAudioEngine) with the same worklet host and the same
 * emulator, loaded from a data: URL of the bundled worklet code. After the engine, a listening stage
 * (splitter -> merger) picks what each ear hears, as the app's Simulator does (apps/desktop/src/audio/engine.ts).
 */
import type {
  AudioSource,
  ControlState,
  Meter,
  PlayerPayload,
  ProgramImage,
  TestSignal,
} from '@fxstudio/contracts';
import {
  CLIPS,
  createAudioEngine,
  listAudioInputs,
  LiveInputError,
  type LiveAudioEngine,
  type LiveInputErrorCode,
} from '@fxstudio/audio';
import { hexToImage } from '@fxstudio/fxcore-core';
import workletCode from 'virtual:player-worklet';
import { PAYLOAD_ELEMENT_ID, PLAYER_FACTORY_ID } from './ids.ts';
import { createPressHold, pressSwitchesOf } from './press.ts';
import { wheelStep } from './wheel.ts';

type ListenMode = 'stereo' | 'left' | 'right';
type SourceTab = 'builtin' | 'file' | 'live';
type LiveChoice = 1 | 2 | 'stereo';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------------------------------------
// Payload

function readPayload(): PlayerPayload {
  const el = document.getElementById(PAYLOAD_ELEMENT_ID);
  return JSON.parse(el?.textContent ?? 'null') as PlayerPayload;
}

/** Say the file can't play, and take away everything that would suggest otherwise (Play, the pedal). */
function damaged(e: unknown): never {
  const text = `This file is damaged and can’t play. Ask for a new copy. (${errText(e)})`;
  const p = document.getElementById('unsupported');
  if (p) {
    p.textContent = text;
    p.hidden = false;
  }
  const play = document.getElementById('play') as HTMLButtonElement | null;
  if (play) {
    play.disabled = true;
    play.title = 'This file can’t play.';
  }
  const status = document.getElementById('status');
  if (status) {
    status.textContent = 'This file can’t play: see the message above.';
    status.classList.add('is-problem');
  }
  for (const el of document.querySelectorAll<HTMLElement>('.pedal-card, .tabs, .panel, .listen'))
    el.hidden = true;
  throw e;
}

/** The parts of the payload the page needs before anything else, checked so a cut-short file says so. */
function checkPayload(p: unknown): asserts p is PlayerPayload {
  const o = p as Partial<PlayerPayload> | null;
  if (!o || typeof o !== 'object') throw new Error('no patch data in the file');
  if (typeof o.programHex !== 'string') throw new Error('the program is missing');
  if (!(typeof o.sampleRate === 'number' && o.sampleRate > 0)) throw new Error('the sample rate is missing');
  const c = o.initialControls;
  if (
    !c ||
    !Array.isArray(c.pots) ||
    c.pots.length !== 6 ||
    !Array.isArray(c.switches) ||
    c.switches.length !== 5
  )
    throw new Error('the starting control settings are missing');
  if (o.controls !== undefined && !Array.isArray(o.controls))
    throw new Error('the control names are damaged');
}

let payload!: PlayerPayload;
let image!: ProgramImage;
try {
  const p: unknown = readPayload();
  checkPayload(p);
  payload = p;
  image = hexToImage(payload.programHex);
} catch (e) {
  damaged(e);
}
const labelOf = (key: string): string | undefined => {
  for (const c of payload.controls ?? []) {
    const k =
      c.control.kind === 'pot' || c.control.kind === 'switch'
        ? `${c.control.kind}:${c.control.index}`
        : c.control.kind;
    if (k === key && c.label.trim()) return c.label.trim();
  }
  return undefined;
};

/** Switches a toggle-mode block reads (ADR-029): press buttons, down only while held. They start up. */
const press = new Set(pressSwitchesOf(payload));
const init = payload.initialControls;
const controls: ControlState = {
  pots: init.pots.map((v) => clamp01(Number(v) || 0)) as ControlState['pots'],
  switches: init.switches.map((on, i) => Boolean(on) && !press.has(i)) as ControlState['switches'],
  tap: false,
  enabled: init.enabled !== false,
};

// ---------------------------------------------------------------------------------------------------------
// Audio

/**
 * An AudioContext whose `destination` is the listening stage: what the engine sends "to the speakers" goes
 * through a splitter and a merger that pick which output each ear hears (the program and meters stay as they
 * are). A subclass, not a proxy, so Web Audio accepts it as a real context (as the desktop app does).
 */
class ListenContext extends AudioContext {
  readonly listenIn: GainNode;
  private readonly split: ChannelSplitterNode;
  private readonly merge: ChannelMergerNode;
  /** What each ear hears [left, right], for the test hook. */
  readonly ears: [AnalyserNode, AnalyserNode];
  constructor(opts: AudioContextOptions) {
    super(opts);
    this.listenIn = new GainNode(this, { gain: 1 });
    this.split = new ChannelSplitterNode(this, { numberOfOutputs: 2 });
    this.merge = new ChannelMergerNode(this, { numberOfInputs: 2 });
    this.listenIn.connect(this.split);
    this.merge.connect(super.destination);
    const ear = () =>
      new AnalyserNode(this, {
        fftSize: 8192,
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      });
    this.ears = [ear(), ear()];
    const earSplit = new ChannelSplitterNode(this, { numberOfOutputs: 2 });
    this.merge.connect(earSplit);
    earSplit.connect(this.ears[0], 0);
    earSplit.connect(this.ears[1], 1);
    this.setListen('stereo');
  }
  setListen(mode: ListenMode): void {
    this.split.disconnect();
    const [l, r] = mode === 'left' ? [0, 0] : mode === 'right' ? [1, 1] : [0, 1];
    this.split.connect(this.merge, l, 0);
    this.split.connect(this.merge, r, 1);
  }
  override get destination(): AudioDestinationNode {
    return this.listenIn as unknown as AudioDestinationNode;
  }
}

interface Engine {
  ctx: ListenContext;
  engine: LiveAudioEngine;
}

let engineP: Promise<Engine> | null = null;
let engineNow: Engine | null = null;
let workletUrl: string | null = null;

/** Make the context and the engine and load the program, once. Must start inside a click (autoplay rules). */
function getEngine(): Promise<Engine> {
  if (engineP) return engineP;
  const ctx = new ListenContext({ latencyHint: 'interactive', sampleRate: payload.sampleRate });
  ctx.setListen(listen);
  // A data: URL, not a Blob URL: Chromium refuses a worklet module from a blob: URL on a file:// page (its
  // origin is opaque, "blob:null/…"), but loads one from a data: URL. Checked with Playwright's Chromium.
  workletUrl ??= `data:text/javascript;charset=utf-8,${encodeURIComponent(workletCode)}`;
  // The emulator itself is built inside the worklet, by id; this side never calls `create`.
  const engine = createAudioEngine(
    ctx,
    {
      id: PLAYER_FACTORY_ID,
      create: () => {
        throw new Error('The emulator runs in the audio worklet.');
      },
    },
    { workletUrl },
  );
  // Reports already on their way from the audio thread when Stop is pressed are dropped.
  engine.onMeter((m) => running && showOutMeter(m));
  engine.onInputMeter((m) => running && showInMeter(m));
  engine.onUserOutputs((leds) => running && showLeds(leds));
  engine.onLiveInputLost(() => {
    // Forget the interface, so the next step plays silence and keeps this message, rather than trying the
    // missing interface again and replacing it with "wasn't found".
    live.deviceId = '';
    $<HTMLSelectElement>('live-device').value = '';
    liveProblem('lost');
    void applySource();
  });
  const p = (async () => {
    await engine.load(image);
    engine.setControls(controls);
    const e = { ctx, engine };
    engineNow = e;
    return e;
  })();
  engineP = p;
  p.catch(() => {
    engineP = null;
    void ctx.close().catch(() => undefined);
  });
  return p;
}

const SILENCE: AudioSource = { kind: 'test', signal: 'silence' };

let running = false;
let busy = false;
let tab: SourceTab = 'builtin';
let builtinKey = `clip:${CLIPS[0]?.id ?? 'guitar-riff'}`;
let file: { name: string; data: ArrayBuffer } | null = null;
let listen: ListenMode = 'stereo';
const live = { deviceId: '', input: 1 as LiveChoice, gainDb: 0 };
let liveOpen = false;

const TESTS: Array<{ signal: TestSignal; label: string; hint: string }> = [
  {
    signal: 'sine',
    label: 'Steady tone (sine)',
    hint: 'A pure beep. Good for hearing volume and tone changes.',
  },
  {
    signal: 'sweep',
    label: 'Rising tone (sweep)',
    hint: 'Slides from low to high. Good for hearing filters.',
  },
  { signal: 'impulse', label: 'Clicks', hint: 'Short clicks. Good for hearing echoes and reverb.' },
  { signal: 'noise', label: 'Hiss (noise)', hint: 'Every pitch at once. Good for hearing filters.' },
];

function builtinSource(key: string): AudioSource {
  const [kind, id = ''] = key.split(':');
  if (kind === 'test') return { kind: 'test', signal: id as TestSignal };
  return { kind: 'clip', id };
}

/** Send the chosen sound to the engine. Never throws: problems are shown in plain words. */
async function applySource(): Promise<void> {
  const e = engineNow;
  if (!e) return;
  try {
    if (tab === 'builtin') {
      liveOpen = false;
      await e.engine.setSource(builtinSource(builtinKey));
      setStatus(running ? playingText() : idleText());
    } else if (tab === 'file') {
      liveOpen = false;
      if (!file) {
        await e.engine.setSource(SILENCE);
        if (running) setStatus('Choose an audio file below (or drop one in the box) to hear it.', true);
        return;
      }
      await e.engine.setSource({ kind: 'file', name: file.name, data: file.data });
      setStatus(running ? playingText() : idleText());
    } else {
      if (!live.deviceId || !running) {
        // Nothing is opened until an interface is picked, and the interface is let go while stopped.
        liveOpen = false;
        await e.engine.setSource(SILENCE);
        if (running) setStatus('Pick your audio interface below to hear your guitar.', true);
        return;
      }
      await e.engine.setSource({
        kind: 'live',
        deviceId: live.deviceId,
        input: live.input,
        gainDb: live.gainDb,
      });
      liveOpen = true;
      const info = e.engine.liveInputInfo();
      liveProblem(null);
      if (info?.monoDevice && live.input !== 1)
        showLiveProblem('This input has only one channel, so it plays into both sides of the pedal.');
      setStatus(playingText());
    }
  } catch (err) {
    if (tab === 'live' && err instanceof LiveInputError) {
      liveOpen = false;
      liveProblem(err.code);
      setStatus('Your guitar can’t be heard: see the message under Live guitar.', true);
    } else if (tab === 'file') {
      setStatus(`This file couldn’t be played. Try a WAV or MP3 file. (${errText(err)})`, true);
      await e.engine.setSource(SILENCE).catch(() => undefined);
    } else setStatus(`The sound couldn’t be started. (${errText(err)})`, true);
  }
}

function playingText(): string {
  return 'Playing: the patch runs on a simulated FXCore chip, as the real pedal would play it.';
}
function idleText(): string {
  return 'Press Play to hear the patch.';
}

async function play(): Promise<void> {
  if (busy || running) return;
  busy = true;
  renderPlay();
  setStatus('Starting…');
  try {
    const fresh = engineP === null;
    const e = await getEngine();
    // Start from scratch, as the app does and as switching the pedal on does: no echoes left from before
    // Stop, and switches that a press turns on or off start off again. (The first Play has just loaded it.)
    if (!fresh) await e.engine.load(image);
    e.engine.setControls(controls);
    running = true;
    await applySource();
    await withinMs(e.engine.start(), START_LIMIT_MS);
    if (tab !== 'live' || liveOpen) setStatus(playingText());
  } catch (err) {
    running = false;
    setStatus(startProblem(err), true);
    if (err instanceof NoSoundOutput && engineNow) {
      // Let go of the guitar input too, as Stop does.
      const e = engineNow;
      if (liveOpen) await e.engine.setSource(SILENCE).catch(() => undefined);
      liveOpen = false;
      await e.engine.stop().catch(() => undefined);
    }
  } finally {
    busy = false;
    renderPlay();
  }
}

/** How long the browser may take to start its sound output. With no output device, some browsers
 * (Firefox on Windows) never finish: say so rather than show "Starting…" for ever. */
const START_LIMIT_MS = 8000;
class NoSoundOutput extends Error {
  override name = 'NoSoundOutput';
}
function withinMs<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new NoSoundOutput('no sound output')), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e)),
    );
  });
}

function startProblem(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'NoSoundOutput')
    return 'The browser couldn’t start the sound. Check that headphones or speakers are plugged in and chosen as the computer’s sound output, then press Play again.';
  if (name === 'NotSupportedError' && !engineNow)
    return `This browser can’t play sound at ${payload.sampleRate} samples per second, the rate this patch was made for. Open this file in Google Chrome or Microsoft Edge.`;
  return `The pedal’s sound engine couldn’t start in this browser. Open this file in Google Chrome or Microsoft Edge. (${errText(err)})`;
}

async function stop(): Promise<void> {
  if (busy || !running) return;
  busy = true;
  running = false;
  renderPlay();
  try {
    const e = engineNow;
    if (e) {
      await e.engine.stop();
      // Let go of the audio interface while stopped (the browser's "using your microphone" sign goes away).
      if (liveOpen) await e.engine.setSource(SILENCE).catch(() => undefined);
      liveOpen = false;
      await e.ctx.suspend().catch(() => undefined);
    }
  } finally {
    busy = false;
    showLeds([false, false]);
    showOutMeter(null);
    showInMeter(null);
    setStatus(idleText());
    renderPlay();
  }
}

function sendControls(): void {
  engineNow?.engine.setControls({
    ...controls,
    pots: [...controls.pots],
    switches: [...controls.switches],
  } as ControlState);
}

// ---------------------------------------------------------------------------------------------------------
// Heading

function renderHeading(): void {
  const title = payload.title?.trim() || 'FXCore patch';
  document.title = title;
  $('title').textContent = title;
  const notes = (payload.notes ?? '').trim();
  const notesEl = $('notes');
  notesEl.textContent = notes;
  notesEl.hidden = notes === '';
  const when = new Date(payload.exportedAt);
  const date = Number.isNaN(when.getTime())
    ? String(payload.exportedAt ?? '')
    : when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const build = $('build');
  build.textContent = '';
  build.append('Build ');
  const code = document.createElement('code');
  code.textContent = String(payload.digest ?? '').slice(0, 12);
  build.append(code, ` · exported ${date}`);
  build.title = `Program fingerprint ${payload.digest}. Mention it when you report back, so we know which version you tried.`;
}

// ---------------------------------------------------------------------------------------------------------
// The pedal

function arcPath(from: number, to: number, r = 17): string {
  const pt = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(20 + r * Math.sin(a)).toFixed(2)} ${(20 - r * Math.cos(a)).toFixed(2)}`;
  };
  if (to - from < 0.5) return '';
  return `M ${pt(from)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${pt(to)}`;
}

function makeCtl(key: string): { wrap: HTMLDivElement; label: string | undefined } {
  const label = labelOf(key);
  const wrap = document.createElement('div');
  wrap.className = `ctl${label ? '' : ' is-unused'}`;
  return { wrap, label };
}
function addLabels(wrap: HTMLElement, label: string | undefined, number: string): void {
  const main = document.createElement('span');
  main.className = 'ctl-label';
  main.textContent = label ?? number;
  const sub = document.createElement('span');
  sub.className = 'ctl-sub';
  sub.textContent = label ? number : 'not used';
  wrap.append(main, sub);
}

function buildPots(): void {
  const host = $('pots');
  controls.pots.forEach((_, i) => {
    const number = `Pot ${i + 1}`;
    const { wrap, label } = makeCtl(`pot:${i}`);
    wrap.title = label
      ? `${number}: ${label}. Drag up or down, scroll, or use the arrow keys. Double-click to go back to where it started.`
      : `${number} does nothing in this patch.`;
    const knob = document.createElement('div');
    knob.className = 'knob';
    knob.tabIndex = 0;
    knob.setAttribute('role', 'slider');
    knob.setAttribute('aria-label', label ? `${number}: ${label}` : `${number} (not used)`);
    knob.setAttribute('aria-valuemin', '0');
    knob.setAttribute('aria-valuemax', '100');
    knob.dataset.testid = `pot-${i}`;
    // The drawing comes from a <template> in the page, so the HTML parser gives it the SVG namespace.
    const svg = $<HTMLTemplateElement>('knob-svg').content.firstElementChild!.cloneNode(true) as SVGElement;
    svg.querySelector('.knob-track')!.setAttribute('d', arcPath(-135, 135));
    const arc = svg.querySelector('.knob-arc')!;
    const pointer = svg.querySelector('.knob-pointer')!;
    knob.append(svg);
    const value = document.createElement('span');
    value.className = 'pot-value';
    const render = () => {
      const v = controls.pots[i]!;
      const angle = -135 + v * 270;
      pointer.setAttribute('transform', `rotate(${angle.toFixed(2)} 20 20)`);
      arc.setAttribute('d', arcPath(-135, angle));
      const pct = Math.round(v * 100);
      knob.setAttribute('aria-valuenow', String(pct));
      knob.setAttribute('aria-valuetext', `${pct} percent`);
      knob.dataset.value = v.toFixed(3);
      value.textContent = `${pct}%`;
    };
    const set = (v: number) => {
      const nv = clamp01(v);
      if (nv === controls.pots[i]) return;
      controls.pots[i] = nv;
      render();
      sendControls();
    };
    let drag: { y: number; v: number } | null = null;
    knob.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; // a right-click opens the menu, it doesn't turn the knob
      knob.setPointerCapture(e.pointerId);
      knob.focus();
      drag = { y: e.clientY, v: controls.pots[i]! };
    });
    knob.addEventListener('pointermove', (e) => {
      if (drag) set(drag.v + (drag.y - e.clientY) / 150);
    });
    const end = () => {
      drag = null;
    };
    knob.addEventListener('pointerup', end);
    knob.addEventListener('pointercancel', end);
    knob.addEventListener(
      'wheel',
      (e) => {
        const v = controls.pots[i]!;
        const step = wheelStep(e);
        // At the end of the range, the wheel scrolls the page as usual.
        if (step === 0 || (step > 0 && v >= 1) || (step < 0 && v <= 0)) return;
        e.preventDefault();
        set(v + step);
      },
      { passive: false },
    );
    knob.addEventListener('dblclick', () => set(init.pots[i] ?? 0.5));
    knob.addEventListener('keydown', (e) => {
      const steps: Record<string, number> = {
        ArrowUp: 0.01,
        ArrowRight: 0.01,
        ArrowDown: -0.01,
        ArrowLeft: -0.01,
        PageUp: 0.1,
        PageDown: -0.1,
      };
      const step = steps[e.key];
      if (step !== undefined) set(controls.pots[i]! + step);
      else if (e.key === 'Home') set(0);
      else if (e.key === 'End') set(1);
      else return;
      e.preventDefault();
    });
    render();
    wrap.append(knob);
    addLabels(wrap, label, number);
    wrap.append(value);
    host.append(wrap);
  });
}

/**
 * Down while held, by pointer or by Space/Enter (Tap and the press switches). Lets go when the pointer is
 * cancelled or the button loses focus, so it can't stick down. Each press lasts at least MIN_PRESS_MS.
 */
function holdable(btn: HTMLButtonElement, set: (down: boolean) => void, title: string): void {
  const hold = createPressHold(set);
  // Stopping lets go at once: nothing stays held down while stopped.
  pressable.push({ btn, title, release: () => (hold.release(), set(false)) });
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || btn.disabled) return;
    btn.setPointerCapture(e.pointerId);
    hold.press();
  });
  btn.addEventListener('pointerup', () => hold.release());
  btn.addEventListener('pointercancel', () => hold.release());
  btn.addEventListener('lostpointercapture', () => hold.release());
  btn.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat && !btn.disabled) hold.press();
  });
  btn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      hold.release();
    }
  });
  btn.addEventListener('blur', () => hold.release());
  btn.addEventListener('click', () => {
    if (!btn.disabled) hold.click();
  });
}

/** A switch a toggle-mode block reads (ADR-029): each press turns something on or off, like a footswitch. */
function buildPressSwitch(i: number, host: HTMLElement): void {
  const number = `Switch ${i + 1}`;
  const { wrap, label } = makeCtl(`switch:${i}`);
  wrap.classList.add('is-press');
  wrap.classList.remove('is-unused'); // a toggle block reads it, labelled or not
  wrap.title = `${number}${label ? `: ${label}` : ''}. This is a press button: each press turns it on or off, like stepping on a footswitch. Click it, or press Space while it is selected.`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toggle press';
  btn.dataset.testid = `switch-${i}`;
  btn.dataset.press = 'yes';
  btn.setAttribute('aria-label', `${number}${label ? `: ${label}` : ''} (press button)`);
  btn.textContent = 'Press';
  const set = (down: boolean) => {
    if (controls.switches[i] === down) return;
    controls.switches[i] = down;
    btn.classList.toggle('is-on', down);
    btn.setAttribute('aria-pressed', String(down));
    sendControls();
  };
  btn.setAttribute('aria-pressed', 'false');
  holdable(btn, set, `${number}${label ? `: ${label}` : ''}. Each press turns it on or off.`);
  wrap.append(btn);
  const main = document.createElement('span');
  main.className = 'ctl-label';
  main.textContent = label ?? number;
  const sub = document.createElement('span');
  sub.className = 'ctl-sub';
  sub.textContent = label ? `${number} · Press` : 'Press';
  wrap.append(main, sub);
  host.append(wrap);
}

function buildSwitches(): void {
  const host = $('switches');
  controls.switches.forEach((_, i) => {
    if (press.has(i)) {
      buildPressSwitch(i, host);
      return;
    }
    const number = `Switch ${i + 1}`;
    const { wrap, label } = makeCtl(`switch:${i}`);
    wrap.title = label ? `${number}: ${label}. Click to flip it.` : `${number} does nothing in this patch.`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toggle';
    btn.dataset.testid = `switch-${i}`;
    btn.setAttribute('aria-label', label ? `${number}: ${label}` : `${number} (not used)`);
    const render = () => {
      const on = controls.switches[i]!;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.textContent = on ? 'On' : 'Off';
    };
    btn.addEventListener('click', () => {
      controls.switches[i] = !controls.switches[i];
      render();
      sendControls();
    });
    render();
    wrap.append(btn);
    addLabels(wrap, label, number);
    host.append(wrap);
  });
}

/** The line under the pedal, worded for the kinds of switch this patch has. */
function pedalHint(): string {
  const latches = controls.switches.some((_, i) => !press.has(i) && labelOf(`switch:${i}`));
  const switches =
    press.size && latches
      ? 'Click an On/Off switch to flip it; a Press button turns its sound on or off each time you press it, like a footswitch.'
      : press.size
        ? 'Each click on a Press button turns its sound on or off, like stepping on a footswitch.'
        : 'Click a switch to flip it.';
  return `Drag a pot up or down, scroll over it, or use the arrow keys. ${switches} Controls marked “not used” do nothing in this patch.`;
}

function buildTap(): void {
  const label = labelOf('tap');
  const wrap = $('tap-wrap');
  wrap.classList.toggle('is-unused', !label);
  $('tap-label').textContent = label ?? 'Tap';
  $('tap-sub').textContent = label ? 'Tap tempo' : 'not used';
  wrap.title = label
    ? `Tap tempo: ${label}. Tap it in time with the music (or press Space while it is selected).`
    : 'Tap tempo does nothing in this patch.';
  const btn = $<HTMLButtonElement>('tap');
  btn.setAttribute('aria-label', label ? `Tap tempo: ${label}` : 'Tap tempo (not used)');
  const set = (down: boolean) => {
    if (controls.tap === down) return;
    controls.tap = down;
    btn.classList.toggle('is-on', down);
    btn.setAttribute('aria-pressed', String(down));
    sendControls();
  };
  btn.setAttribute('aria-pressed', 'false');
  holdable(
    btn,
    set,
    label ? `Tap tempo: ${label}. Tap it in time with the music.` : 'Tap tempo does nothing in this patch.',
  );
}

function buildFootswitch(): void {
  const label = labelOf('footswitch');
  const wrap = $('foot-wrap');
  wrap.classList.toggle('is-unused', !label);
  $('foot-label').textContent = label ?? 'Footswitch';
  const btn = $<HTMLButtonElement>('footswitch');
  btn.setAttribute('aria-label', `Footswitch${label ? `: ${label}` : ''}`);
  const render = () => {
    btn.classList.toggle('is-on', controls.enabled);
    btn.setAttribute('aria-checked', String(controls.enabled));
    $('foot-text').textContent = controls.enabled ? 'Effect on' : 'Bypassed';
    btn.title = controls.enabled
      ? 'The effect is on. Click to bypass it (turn the effect off), like stepping on the pedal’s footswitch.'
      : 'Bypassed: the effect is off. Click to turn it back on.';
  };
  btn.addEventListener('click', () => {
    controls.enabled = !controls.enabled;
    render();
    sendControls();
  });
  render();
}

function showLeds(leds: [boolean, boolean]): void {
  leds.forEach((on, i) => {
    const el = $(`led-${i}`);
    el.classList.toggle('is-on', on);
    el.setAttribute('aria-label', `Light ${i + 1} ${on ? 'on' : 'off'}`);
  });
}

// ---------------------------------------------------------------------------------------------------------
// Meters

const fmtAttr = (db: number) => (Number.isFinite(db) && db > -120 ? db.toFixed(1) : '-inf');
const meterPos = (db: number) => (Number.isFinite(db) ? clamp01((db + 60) / 60) : 0);

function latchClip(id: string, on: boolean, what: string): void {
  const el = $(id);
  if (on) el.dataset.latched = 'true';
  const latched = el.dataset.latched === 'true';
  el.classList.toggle('is-on', latched);
  el.setAttribute('aria-pressed', String(latched));
  el.setAttribute(
    'aria-label',
    latched ? `${what} clipped (too loud). Click to reset the light.` : `${what} clip light: off`,
  );
  el.title = latched
    ? `The ${what.toLowerCase()} got too loud (clipped) at some point. Click to reset the light.`
    : `Lights up and stays lit if the ${what.toLowerCase()} ever gets too loud (clips).`;
}

function showOutMeter(m: Meter | null): void {
  const el = $('out-meter');
  const peak = m ? Math.max(m.peakDb[0], m.peakDb[1]) : -Infinity;
  const rms = m ? Math.max(m.rmsDb[0], m.rmsDb[1]) : -Infinity;
  el.dataset.peakDb = fmtAttr(peak);
  el.dataset.rmsDb = fmtAttr(rms);
  $('out-fill').style.width = `${meterPos(peak) * 100}%`;
  const bar = el.querySelector('.meter-bar')!;
  bar.classList.toggle('is-clip', !!m?.clipped);
  bar.setAttribute('aria-valuenow', String(Math.round(Math.max(-60, Math.min(0, peak)))));
  if (m?.clipped) latchClip('out-clip', true, 'Output');
}

const inHistory: Array<{ t: number; v: number }> = [];
function showInMeter(m: Meter | null): void {
  const el = $('in-meter');
  const l = m ? m.peakDb[0] : -Infinity;
  const r = m ? m.peakDb[1] : -Infinity;
  const peak = Math.max(l, r);
  el.dataset.peakDb = fmtAttr(peak);
  el.dataset.peakL = fmtAttr(l);
  el.dataset.peakR = fmtAttr(r);
  $('in-fill').style.width = `${meterPos(peak) * 100}%`;
  const bar = el.querySelector('.meter-bar')!;
  bar.classList.toggle('is-clip', !!m?.clipped);
  bar.setAttribute('aria-valuenow', String(Math.round(Math.max(-60, Math.min(0, peak)))));
  if (m?.clipped) latchClip('in-clip', true, 'Guitar input');
  // The loudest reading over the last second, so the advice doesn't flicker with every note.
  const now = performance.now();
  inHistory.push({ t: now, v: peak });
  while (inHistory.length && now - inHistory[0]!.t > 1000) inHistory.shift();
  const held = m ? Math.max(...inHistory.map((h) => h.v)) : -Infinity;
  $('in-hint').textContent = !running
    ? 'Press Play to see your guitar’s level.'
    : !m
      ? 'Waiting for sound from the interface…'
      : held < -15
        ? 'Quiet. Play hard and turn the gain knob on your interface up until the loudest notes reach the green zone.'
        : held <= -9
          ? 'Good level.'
          : 'Loud. Fine as long as the Clip light stays off; turning the interface down a little leaves room.';
}

// ---------------------------------------------------------------------------------------------------------
// Sound sources

function setStatus(text: string, problem = false): void {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('is-problem', problem);
}

function renderPlay(): void {
  const btn = $<HTMLButtonElement>('play');
  btn.textContent = running ? '■ Stop' : '▶ Play';
  btn.setAttribute('aria-pressed', String(running));
  btn.disabled = busy || !supported;
  btn.title = running ? 'Stop the sound.' : 'Hear the patch with the sound picked below.';
  renderPressable();
}

/** Press buttons and Tap, with what each does while playing, so they can be turned off while stopped. */
const pressable: Array<{ btn: HTMLButtonElement; title: string; release: () => void }> = [];
const PRESS_WHILE_STOPPED = 'Press Play first: this button only does something while the sound is playing.';

/**
 * Press buttons and Tap work only while the sound plays (a press while stopped would never reach the program,
 * and Play starts it afresh anyway). While stopped they are greyed out and say "Press Play first".
 */
function renderPressable(): void {
  const on = running && !busy;
  for (const p of pressable) {
    if (!on) p.release();
    p.btn.disabled = !on;
    p.btn.title = on ? p.title : PRESS_WHILE_STOPPED;
  }
  const hint = document.getElementById('press-hint');
  if (hint) hint.hidden = on || (press.size === 0 && !labelOf('tap'));
}

function selectTab(t: SourceTab): void {
  tab = t;
  for (const name of ['builtin', 'file', 'live'] as const) {
    const on = name === t;
    $(`tab-${name}`).setAttribute('aria-selected', String(on));
    $(`tab-${name}`).tabIndex = on ? 0 : -1;
    $(`panel-${name}`).hidden = !on;
  }
  if (t === 'live' && !devicesListed && hasMic) void lookForInputs();
  if (running) void applySource();
}

/** The usual keys for a row of tabs: Left/Right move to the next one (round), Home/End to the ends. */
function onTabKey(e: KeyboardEvent): void {
  const tabs = (['builtin', 'file', 'live'] as const).filter(
    (n) => !$<HTMLButtonElement>(`tab-${n}`).disabled,
  );
  const at = tabs.indexOf(tab);
  let next: number;
  if (e.key === 'ArrowRight') next = (at + 1) % tabs.length;
  else if (e.key === 'ArrowLeft') next = (at - 1 + tabs.length) % tabs.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = tabs.length - 1;
  else return;
  e.preventDefault();
  const name = tabs[next]!;
  if (name !== tab) selectTab(name);
  $(`tab-${name}`).focus();
}

function buildBuiltin(): void {
  const sel = $<HTMLSelectElement>('builtin');
  const group = (label: string, items: Array<{ key: string; label: string; hint: string }>) => {
    const g = document.createElement('optgroup');
    g.label = label;
    for (const it of items) {
      const o = document.createElement('option');
      o.value = it.key;
      o.textContent = it.label;
      o.title = it.hint;
      g.append(o);
    }
    sel.append(g);
  };
  group(
    'Recordings',
    CLIPS.map((c) => ({ key: `clip:${c.id}`, label: c.title, hint: c.description })),
  );
  group(
    'Test sounds',
    TESTS.map((t) => ({ key: `test:${t.signal}`, label: t.label, hint: t.hint })),
  );
  const hint = () => {
    const [kind, id] = builtinKey.split(':');
    $('builtin-hint').textContent =
      (kind === 'clip'
        ? CLIPS.find((c) => c.id === id)?.description
        : TESTS.find((t) => t.signal === id)?.hint) ?? '';
  };
  sel.value = builtinKey;
  hint();
  sel.addEventListener('change', () => {
    builtinKey = sel.value;
    hint();
    if (running) void applySource();
  });
}

async function takeFile(f: File | undefined): Promise<void> {
  if (!f) return;
  try {
    file = { name: f.name, data: await f.arrayBuffer() };
    $('file-name').textContent = `Playing “${f.name}” over and over. The file stays on this computer.`;
    $('file-name').title = f.name;
  } catch (e) {
    setStatus(`That file couldn’t be read. (${errText(e)})`, true);
    return;
  }
  if (running) await applySource();
  else setStatus(`“${f.name}” is ready. Press Play to hear it through the pedal.`);
}

function buildFile(): void {
  const input = $<HTMLInputElement>('file');
  input.addEventListener('change', () => void takeFile(input.files?.[0]));
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation(); // the page's own drop handler below would read the same file again
    drop.classList.remove('is-over');
    void takeFile(e.dataTransfer?.files?.[0]);
  });
  // A file dropped anywhere else must not make the browser leave this page to open it.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (tab === 'file') void takeFile(e.dataTransfer?.files?.[0]);
  });
}

// ---------------------------------------------------------------------------------------------------------
// Live guitar

/** Only to word help for the computer in front of the client; nothing changes how the pedal runs. */
const UA = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const ON_MAC = /Macintosh|Mac OS X/.test(UA);
const BROWSER = /Edg\//.test(UA)
  ? 'Microsoft Edge'
  : /Firefox\//.test(UA)
    ? 'Firefox'
    : /Chrome\//.test(UA)
      ? 'Google Chrome'
      : /Safari\//.test(UA)
        ? 'Safari'
        : 'your browser';

const hasMic = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
let devicesListed = false;
let listing = false;

const LIVE_TEXT: Record<LiveInputErrorCode | 'lost', string> = {
  'permission-denied': `The browser wasn’t allowed to use your audio interface (browsers call every input a microphone). Allow the microphone for this page, then press Look for inputs. Still blocked? Open ${ON_MAC ? 'System Settings → Privacy & Security → Microphone' : 'Settings → Privacy & security → Microphone'} and turn it on for ${BROWSER}.`,
  'not-found':
    'Your audio interface wasn’t found. Check that it is plugged in and switched on, then press Look for inputs and pick it again.',
  busy: 'Your audio interface is there, but it couldn’t be started. Close other programs that use sound (music players, video calls, recording software), or unplug it and plug it back in. Then press Look for inputs.',
  unsupported: 'This browser can’t use audio inputs. Open this file in Google Chrome or Microsoft Edge.',
  unknown:
    'Your audio interface couldn’t be opened. Unplug it, plug it back in, then press Look for inputs and pick it again.',
  lost: 'Your audio interface was disconnected. Plug it back in, press Look for inputs and pick it again.',
};

function showLiveProblem(text: string | null): void {
  const el = $('live-problem');
  el.textContent = text ?? '';
  el.hidden = !text;
  // With no input there's no level to show: give the message the meter's room, so the page still fits.
  $('in-meter').hidden = !!text;
}
function liveProblem(code: LiveInputErrorCode | 'lost' | null): void {
  showLiveProblem(code ? LIVE_TEXT[code] : null);
  $('live-problem').dataset.code = code ?? '';
}

async function lookForInputs(): Promise<void> {
  if (listing) return;
  listing = true;
  const btn = $<HTMLButtonElement>('live-look');
  btn.disabled = true;
  btn.textContent = 'Looking…';
  try {
    const list = await listAudioInputs(navigator.mediaDevices);
    devicesListed = true;
    const sel = $<HTMLSelectElement>('live-device');
    sel.textContent = '';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = list.length ? 'Pick your audio interface…' : 'No audio inputs found';
    sel.append(first);
    list.forEach((d, i) => {
      if (!d.deviceId) return;
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Audio input ${i + 1}`;
      sel.append(o);
    });
    sel.value = list.some((d) => d.deviceId === live.deviceId) ? live.deviceId : '';
    live.deviceId = sel.value;
    if (list.length === 0)
      showLiveProblem('No audio inputs were found. Plug your interface in, then press Look for inputs.');
    else liveProblem(null);
  } catch (e) {
    liveProblem(e instanceof LiveInputError ? e.code : 'unknown');
  } finally {
    listing = false;
    btn.disabled = false;
    btn.textContent = 'Look for inputs';
  }
}

function buildLive(): void {
  if (!hasMic) {
    const t = $<HTMLButtonElement>('tab-live');
    t.disabled = true;
    t.title =
      'This browser can’t use an audio interface. Open this file in Chrome or Edge to play your guitar live.';
  }
  $('live-look').addEventListener('click', () => void lookForInputs());
  const sel = $<HTMLSelectElement>('live-device');
  sel.addEventListener('change', () => {
    live.deviceId = sel.value;
    if (running) void applySource();
    else if (live.deviceId) setStatus('Interface picked. Press Play and play your guitar.');
  });
  for (const r of document.querySelectorAll<HTMLInputElement>('input[name="live-input"]'))
    r.addEventListener('change', () => {
      if (!r.checked) return;
      live.input = r.value === 'stereo' ? 'stereo' : r.value === '2' ? 2 : 1;
      if (running) void applySource();
    });
  const trim = $<HTMLInputElement>('live-trim');
  const out = $('live-trim-out');
  const showTrim = () => {
    const db = Number(trim.value);
    out.textContent = `${db > 0 ? '+' : db < 0 ? '−' : ''}${Math.abs(db)} dB`;
    trim.setAttribute('aria-valuetext', out.textContent);
  };
  trim.title = 'Turns your guitar up or down before the pedal. Set the gain knob on the interface first.';
  trim.addEventListener('input', () => {
    live.gainDb = Number(trim.value);
    showTrim();
    if (running && liveOpen) void applySource();
  });
  showTrim();
  for (const id of ['in-clip', 'out-clip'])
    $(id).addEventListener('click', () => {
      $(id).dataset.latched = 'false';
      latchClip(id, false, id === 'in-clip' ? 'Guitar input' : 'Output');
    });
  latchClip('in-clip', false, 'Guitar input');
  latchClip('out-clip', false, 'Output');
}

// ---------------------------------------------------------------------------------------------------------
// Start-up

const supported = typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined';

function main(): void {
  renderHeading();
  buildPots();
  buildSwitches();
  buildTap();
  buildFootswitch();
  $('leds-wrap').hidden = !payload.usesLeds;
  $('pedal-hint').textContent = pedalHint();
  buildBuiltin();
  buildFile();
  buildLive();
  for (const name of ['builtin', 'file', 'live'] as const)
    $(`tab-${name}`).addEventListener('click', () => selectTab(name));
  $('tablist').addEventListener('keydown', onTabKey);
  selectTab(tab); // only the chosen tab is in the Tab order; the arrow keys reach the others
  $('play').addEventListener('click', () => void (running ? stop() : play()));
  const listenSel = $<HTMLSelectElement>('listen');
  listenSel.title = 'Only changes what you hear on this computer. The pedal’s two outputs stay the same.';
  listenSel.addEventListener('change', () => {
    listen = listenSel.value as ListenMode;
    engineNow?.ctx.setListen(listen);
  });
  if (!supported) {
    const p = $('unsupported');
    p.textContent =
      'This browser can’t play the pedal: it lacks a part of Web Audio (AudioWorklet) the pedal needs. Open this file in Google Chrome or Microsoft Edge on a computer.';
    p.hidden = false;
  }
  renderPlay();
  setStatus(supported ? idleText() : 'Open this file in Chrome or Edge to hear the patch.', !supported);
  if (new URLSearchParams(location.search).has('test')) exposeTestHook();
}

/** Only with ?test in the address: lets automated tests read what each ear hears. */
function exposeTestHook(): void {
  const peak = (a: AnalyserNode) => {
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    let p = 0;
    for (const x of buf) p = Math.max(p, Math.abs(x));
    return p > 0 ? 20 * Math.log10(p) : -Infinity;
  };
  (window as unknown as { __fxplayer: unknown }).__fxplayer = {
    earPeaksDb: () => (engineNow ? (engineNow.ctx.ears.map(peak) as [number, number]) : null),
    sampleRate: () => engineNow?.ctx.sampleRate ?? null,
    controls: () => JSON.parse(JSON.stringify(controls)) as ControlState,
    digest: () => image.digest,
  };
}

main();
