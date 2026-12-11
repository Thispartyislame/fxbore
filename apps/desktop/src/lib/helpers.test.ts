import { describe, expect, it } from 'vitest';
import type { ParamDef } from '@fxstudio/contracts';
import { BLOCKS, utilGain } from '@fxstudio/blocks';
import { validateEdge } from '@fxstudio/graph';
import { compilePatch } from '../services.ts';
import { createPatchStore } from '../store/patchStore.ts';
import { formatValue, fromSlider, numberText, toSlider, unitLabel } from './format.ts';
import { filterPalette } from './palette.ts';
import {
  meterFill,
  meterLevel,
  percentText,
  RESOURCE_INFO,
  RESOURCE_ORDER,
  topConsumers,
} from './resources.ts';
import { linesForNodes, nodeForLine } from './code.ts';
import { getLearnMode, LEARN_MODE_KEY, setLearnMode } from './learnMode.ts';
import { historyActionFor } from './useUndoShortcuts.ts';
import {
  FIT_EDGE_PX,
  freeSpot,
  inHandle,
  MIN_FIT_ZOOM,
  outHandle,
  portFromHandle,
  readableFit,
  toFlowEdges,
  toFlowNodes,
} from './flow.ts';

function wiredGraph() {
  const store = createPatchStore({
    defs: BLOCKS,
    validate: (g, f, t) => validateEdge(g, f, t, BLOCKS),
  });
  const s = store.getState;
  const i = s().addNode('io.input', { x: 0, y: 0 });
  const g = s().addNode('util.gain', { x: 200, y: 0 });
  const o = s().addNode('io.output', { x: 400, y: 0 });
  s().connect({ node: i, port: 'l' }, { node: g, port: 'in' });
  s().connect({ node: g, port: 'out' }, { node: o, port: 'l' });
  return s().graph;
}

describe('format', () => {
  it('formats engineering units', () => {
    expect(formatValue(2000, 'Hz')).toBe('2.00 kHz');
    expect(formatValue(440, 'Hz')).toBe('440 Hz');
    expect(formatValue(-6, 'dB')).toBe('-6.0 dB');
    expect(formatValue(3, 'dB')).toBe('+3.0 dB');
    expect(formatValue(1500, 'ms')).toBe('1.50 s');
    expect(formatValue(4, 'ratio')).toBe('4:1');
    expect(unitLabel('none')).toBe('');
  });
  it('number boxes show a sensible precision, never float noise', () => {
    expect(numberText(523.448123)).toBe('523.4');
    expect(numberText(12.345678)).toBe('12.35');
    expect(numberText(0.1 + 0.2)).toBe('0.3');
    expect(numberText(-6)).toBe('-6');
    expect(numberText(6000)).toBe('6000');
  });
  it('log taper round-trips through the slider', () => {
    const p: ParamDef = {
      ...(utilGain.params[0] as ParamDef),
      unit: 'Hz',
      min: 100,
      max: 12000,
      step: 10,
      taper: 'log',
    };
    expect(toSlider(p, 100)).toBe(0);
    expect(toSlider(p, 12000)).toBeCloseTo(1);
    expect(fromSlider(p, toSlider(p, 2000))).toBe(2000);
  });
  it('linear slider snaps to step', () => {
    const p = utilGain.params[0] as ParamDef; // -60..12 dB, step 0.1
    expect(fromSlider(p, 0.5)).toBe(-24);
    expect(fromSlider(p, 2)).toBe(12);
  });
});

describe('palette', () => {
  it('groups by category in order and searches docs', () => {
    const cats = filterPalette(BLOCKS, '').map((g) => g.category);
    expect(cats[0]).toBe('io');
    expect(cats).toContain('control');
    expect(new Set(cats).size).toBe(cats.length);
    const vol = filterPalette(BLOCKS, 'volume knob');
    expect(vol.flatMap((g) => g.blocks.map((b) => b.type))).toContain('util.gain');
    expect(filterPalette(BLOCKS, 'zzz')).toEqual([]);
  });
});

describe('resources', () => {
  it('classifies levels and fills', () => {
    expect(meterLevel(10, 100)).toBe('ok');
    expect(meterLevel(80, 100)).toBe('warn');
    expect(meterLevel(101, 100)).toBe('over');
    expect(meterFill(200, 100)).toBe(1);
    expect(meterFill(0, 0)).toBe(0);
    expect(percentText(7, 3500)).toBe('<1%');
    expect(percentText(0, 3500)).toBe('0%');
    expect(percentText(350, 3500)).toBe('10%');
  });
  it('lists no top consumers for a resource the pipeline cannot measure', () => {
    const { report } = compilePatch(wiredGraph());
    expect(topConsumers({ ...report, unknown: ['instructions'] }, 'instructions')).toEqual([]);
  });
  it('puts the execution-time budget first with the agreed beginner wording', () => {
    expect(RESOURCE_ORDER[0]).toBe('insclks');
    expect(RESOURCE_INFO.insclks.label).toBe('Time per sample');
  });
  it('lists the top consumers', () => {
    const { report } = compilePatch(wiredGraph());
    const top = topConsumers(report, 'instructions');
    const max = Math.max(...Object.values(report.byNode).map((u) => u.instructions ?? 0));
    expect(top[0]?.amount).toBe(max);
    expect(top.map((t) => t.amount)).toEqual([...top.map((t) => t.amount)].sort((a, b) => b - a));
  });
});

describe('code pane origins', () => {
  it('tags lines with the block that made them', () => {
    const { asm } = compilePatch(wiredGraph());
    expect(asm.lines.some((l) => /placeholder/i.test(l.text))).toBe(false);
    const gainLines = linesForNodes(asm, ['gain-1']);
    expect(gainLines.length).toBeGreaterThan(0);
    expect(nodeForLine(asm, gainLines[0]!)).toBe('gain-1');
    expect(nodeForLine(asm, 0)).toBeUndefined();
    expect(linesForNodes(asm, [])).toEqual([]);
  });
  it('is deterministic', () => {
    const a = compilePatch(wiredGraph());
    const b = compilePatch(wiredGraph());
    expect(a.asm).toEqual(b.asm);
    expect(a.image?.digest).toBe(b.image?.digest);
  });
});

describe('flow mapping', () => {
  it('maps handles and graph to React Flow shapes', () => {
    expect(portFromHandle(inHandle('l'))).toBe('l');
    expect(portFromHandle(outHandle('out'))).toBe('out');
    expect(portFromHandle(null)).toBeNull();
    const g = wiredGraph();
    const nodes = toFlowNodes(g, BLOCKS, { nodes: ['gain-1'], edges: [] });
    expect(nodes.find((n) => n.id === 'gain-1')?.selected).toBe(true);
    const edges = toFlowEdges(g, BLOCKS, { nodes: [], edges: [] });
    expect(edges[0]).toMatchObject({ source: 'input-1', sourceHandle: 'out:l', targetHandle: 'in:in' });
    expect(edges[0]!.className).toContain('wire-audio');
  });
});

describe('learn mode + shortcuts', () => {
  it('stores the first-launch answer', () => {
    const m = new Map<string, string>();
    const st = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    };
    expect(getLearnMode(st)).toBeNull();
    setLearnMode('beginner', st);
    expect(m.get(LEARN_MODE_KEY)).toBe('beginner');
    expect(getLearnMode(st)).toBe('beginner');
  });
  it('maps undo/redo keys', () => {
    const k = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) =>
      historyActionFor({ key, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
    expect(k('z', { ctrlKey: true })).toBe('undo');
    expect(k('Z', { metaKey: true, shiftKey: true })).toBe('redo');
    expect(k('y', { ctrlKey: true })).toBe('redo');
    expect(k('z')).toBeNull();
    expect(k('a', { metaKey: true })).toBe('selectAll');
  });
});

describe('readable fit to view', () => {
  it('centres and zooms in (up to 1.2) when the blocks fit', () => {
    const v = readableFit({ x: 0, y: 0, width: 400, height: 100 }, 1200, 600);
    expect(v.zoom).toBe(1.2);
    expect(v.x + (400 * v.zoom) / 2).toBeCloseTo(600);
    expect(v.y + (100 * v.zoom) / 2).toBeCloseTo(300);
  });
  it('never zooms out below the readable minimum; too wide starts at the left edge', () => {
    // The Tremolo lesson patch (three blocks, 960 px wide) in a 1366 x 768 window's canvas (826 px).
    const v = readableFit({ x: 0, y: 0, width: 960, height: 160 }, 826, 330);
    expect(MIN_FIT_ZOOM).toBe(1);
    expect(v.zoom).toBe(MIN_FIT_ZOOM);
    expect(v.x).toBe(FIT_EDGE_PX);
    expect(v.y + (160 * v.zoom) / 2).toBeCloseTo(165);
  });
});

describe('blocks added by click or Enter', () => {
  it('land in a free spot to the right, never on top of another block', () => {
    expect(freeSpot([], 100, 100, 16)).toEqual({ x: 100, y: 100 });
    const a = { position: { x: 100, y: 100 }, measured: { width: 180, height: 90 } };
    const p = freeSpot([a], 100, 100, 16);
    expect(p.y).toBe(100);
    expect(p.x).toBeGreaterThanOrEqual(100 + 180 + 24);
    const q = freeSpot([a, { position: p }], 100, 100, 16);
    expect(q.x).toBeGreaterThanOrEqual(p.x + 200 + 24);
    // Far enough below is free already.
    expect(freeSpot([a], 100, 300, 16)).toEqual({ x: 100, y: 300 });
  });
});
